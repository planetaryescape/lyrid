import { Native } from "@effect/ui-native";
import { Appearance, Pressable } from "@effect/ui-native/kit";
import { Schema } from "effect";
import { type Component, UiSchema } from "effect/ui";
import { ParagraphTheme, ParagraphTypeface } from "../ParagraphView";
import {
  DEFAULT_READING_APPEARANCE,
  ReadingAppearance,
  ReadingSpacing,
  readingPalette,
  resetReadingAppearance,
  stepReadingSize,
} from "./ReadingAppearance";
import { ReadingAppearancePreview } from "./ReadingAppearancePreview";

export const ReadingAppearanceMessage = UiSchema.TaggedEnum({
  ThemeSelected: { theme: ParagraphTheme },
  TypefaceSelected: { typeface: ParagraphTypeface },
  SizeStepped: { direction: Schema.Literals([-1, 1]) },
  SpacingSelected: { spacing: ReadingSpacing },
  JustificationToggled: {},
  ParagraphStyleSelected: { indented: Schema.Boolean },
  TextReset: {},
  SystemAppearanceChanged: { scheme: Schema.Literals(["light", "dark"]) },
});
type ReadingAppearanceMessage = typeof ReadingAppearanceMessage.Type;

export const ReadingAppearanceEvents = UiSchema.TaggedEnum({
  Changed: { appearance: ReadingAppearance },
});
type ReadingAppearanceEvents = typeof ReadingAppearanceEvents.Type;

function changed(
  $: Component.Update<
    {
      readonly appearance: ReadingAppearance;
      readonly systemScheme: "light" | "dark";
    },
    ReadingAppearanceMessage,
    ReadingAppearanceEvents,
    { readonly appearance?: ReadingAppearance }
  >,
  appearance: ReadingAppearance,
) {
  return $.evolve({ appearance }).emit(
    ReadingAppearanceEvents.Changed({ appearance }),
  );
}

const spacingLabels = { 0.16: "Snug", 0.32: "Even", 0.5: "Airy" };

function choice(
  h: Native.H<ReadingAppearanceMessage>,
  label: string,
  selected: boolean,
  message: ReadingAppearanceMessage,
  ink: string,
  hint?: string,
) {
  return Pressable(h, { onPress: message })
    .prop("testID", `reading-appearance-${label.toLowerCase()}`)
    .prop("role", "button")
    .prop("accessibilityLabel", label)
    .prop("accessibilityHint", hint)
    .prop("accessibilityState", { selected })
    .style({
      minHeight: 44,
      padding: 12,
      borderWidth: selected ? 2 : 1,
      borderColor: ink,
      borderRadius: 8,
    })
    .children(h.text.style({ color: ink }).children(label));
}

export const ReadingAppearancePanel = Native.component({
  name: "ReadingAppearancePanel",
  model: Schema.Struct({
    appearance: ReadingAppearance,
    systemScheme: Schema.Literals(["light", "dark"]),
  }),
  message: ReadingAppearanceMessage,
  props: Schema.Struct({
    appearance: Schema.optionalKey(ReadingAppearance),
  }),
  events: ReadingAppearanceEvents,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      appearance: $.props.appearance ?? DEFAULT_READING_APPEARANCE,
      systemScheme: "light",
    }),
  update: {
    ThemeSelected: ($, { theme }) =>
      changed($, { ...$.model.appearance, theme }),
    TypefaceSelected: ($, { typeface }) =>
      changed($, { ...$.model.appearance, typeface }),
    SizeStepped: ($, { direction }) =>
      changed($, stepReadingSize($.model.appearance, direction)),
    SpacingSelected: ($, { spacing }) =>
      changed($, { ...$.model.appearance, spacing }),
    JustificationToggled: ($) =>
      changed($, {
        ...$.model.appearance,
        justified: !$.model.appearance.justified,
      }),
    ParagraphStyleSelected: ($, { indented }) =>
      changed($, { ...$.model.appearance, indented }),
    TextReset: ($) => changed($, resetReadingAppearance($.model.appearance)),
    SystemAppearanceChanged: ($, { scheme }) =>
      $.evolve({ systemScheme: scheme }),
  },
  subscriptions: () => [
    Appearance.onChange((scheme) =>
      ReadingAppearanceMessage.SystemAppearanceChanged({ scheme }),
    ),
  ],
  view: (h, { appearance, systemScheme }) => {
    const { ink, page } = readingPalette(appearance.theme, systemScheme);
    const heading = (label: string) =>
      h.text
        .prop("role", "heading")
        .style({ color: ink, fontSize: 20, fontWeight: "600" })
        .children(label);
    return h.scroll
      .prop("testID", "reading-appearance-panel")
      .style({ flex: 1, backgroundColor: page })
      .children(
        h.view.style({ padding: 16, gap: 12 }).children(
          heading("Reading appearance"),
          heading("Theme"),
          ...ParagraphTheme.literals.map((theme) =>
            choice(
              h,
              theme.charAt(0).toUpperCase() + theme.slice(1),
              appearance.theme === theme,
              ReadingAppearanceMessage.ThemeSelected({ theme }),
              ink,
              theme === "auto"
                ? "Follows the light or dark setting of your device"
                : undefined,
            ),
          ),
          heading("Typeface"),
          ...ParagraphTypeface.literals.map((typeface) =>
            choice(
              h,
              typeface === "serif" ? "Serif" : "Sans",
              appearance.typeface === typeface,
              ReadingAppearanceMessage.TypefaceSelected({ typeface }),
              ink,
            ),
          ),
          heading("Size"),
          h.text
            .prop("testID", "reading-appearance-size")
            .prop("accessibilityLabel", "Text size")
            .prop("accessibilityValue", {
              min: 80,
              max: 160,
              now: appearance.sizeStep * 5,
              text: `${appearance.sizeStep * 5} percent`,
            })
            .style({ color: ink })
            .children(`${appearance.sizeStep * 5}%`),
          ...([-1, 1] as const).map((direction) => {
            const label = direction === -1 ? "Smaller text" : "Larger text";
            const disabled =
              appearance.sizeStep === (direction === -1 ? 16 : 32);
            return Pressable(h, {
              props: { disabled },
              onPress: ReadingAppearanceMessage.SizeStepped({ direction }),
            })
              .prop("testID", `reading-appearance-size-${direction}`)
              .prop("role", "button")
              .prop("accessibilityLabel", label)
              .prop("accessibilityHint", "Changes text size by 5 percent")
              .style({ minHeight: 44, padding: 12 })
              .children(h.text.style({ color: ink }).children(label));
          }),
          heading("Spacing"),
          ...ReadingSpacing.literals.map((spacing) =>
            choice(
              h,
              spacingLabels[spacing],
              appearance.spacing === spacing,
              ReadingAppearanceMessage.SpacingSelected({ spacing }),
              ink,
            ),
          ),
          heading("Paragraphs"),
          ...([false, true] as const).map((indented) =>
            choice(
              h,
              indented ? "Indented" : "Spaced",
              appearance.indented === indented,
              ReadingAppearanceMessage.ParagraphStyleSelected({ indented }),
              ink,
            ),
          ),
          Pressable(h, {
            onPress: ReadingAppearanceMessage.JustificationToggled(),
          })
            .prop("testID", "reading-appearance-justify")
            .prop("role", "switch")
            .prop("accessibilityLabel", "Justify text")
            .prop("accessibilityState", { checked: appearance.justified })
            .style({ minHeight: 44, padding: 12 })
            .children(h.text.style({ color: ink }).children("Justify text")),
          choice(
            h,
            "Reset text settings",
            false,
            ReadingAppearanceMessage.TextReset(),
            ink,
            "Resets text settings and keeps your theme",
          ),
          heading("Preview"),
          ReadingAppearancePreview(h, appearance),
        ),
      );
  },
});
