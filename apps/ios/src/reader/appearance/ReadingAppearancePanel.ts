import { Native } from "@effect/ui-native";
import { Pressable, Switch } from "@effect/ui-native/kit";
import { Schema } from "effect";
import { Command, type Component, UiSchema } from "effect/ui";
import { ParagraphTheme, ParagraphTypeface } from "../ParagraphView";
import {
  DEFAULT_READING_APPEARANCE,
  ReadingAppearance,
  ReadingSpacing,
  resetReadingAppearance,
  stepReadingSize,
} from "./ReadingAppearance";
import { nativeButtons } from "../../ui/native";
import { symbol, text, title } from "../../ui/pieces";
import { palettes, SetTheme, theme } from "../../ui/theme";
import { serif, type } from "../../ui/type";
import { ReadingAppearancePreview } from "./ReadingAppearancePreview";

export const ReadingAppearanceMessage = UiSchema.TaggedEnum({
  ThemeSelected: { theme: ParagraphTheme },
  TypefaceSelected: { typeface: ParagraphTypeface },
  SizeStepped: { direction: Schema.Literals([-1, 1]) },
  SpacingSelected: { spacing: ReadingSpacing },
  JustificationToggled: {},
  ParagraphStyleSelected: { indented: Schema.Boolean },
  TextReset: {},
});
type ReadingAppearanceMessage = typeof ReadingAppearanceMessage.Type;

export const ReadingAppearanceEvents = UiSchema.TaggedEnum({
  Changed: { appearance: ReadingAppearance },
});
type ReadingAppearanceEvents = typeof ReadingAppearanceEvents.Type;

function changed(
  $: Component.Update<
    { readonly appearance: ReadingAppearance },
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

const typefaceLabels = {
  serif: "Serif",
  book: "Book",
  sans: "Sans",
  legible: "Legible",
};
const spacingLabels = { 0.16: "Snug", 0.32: "Even", 0.5: "Airy" };

type Messages = Native.H<ReadingAppearanceMessage>;

const capitalized = (word: string) =>
  word.charAt(0).toUpperCase() + word.slice(1);

function sample(h: Messages, name: ParagraphTheme) {
  const letters = (words: string, shown: "paper" | "night" | typeof name) => {
    const palette = palettes[shown === "auto" ? "paper" : shown];
    return h.view
      .style({
        flex: 1,
        height: 46,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: palette.page,
      })
      .children(
        text(h, words, { fontFamily: serif, fontSize: 20 }, palette.ink),
      );
  };
  return name === "auto"
    ? [letters("A", "paper"), letters("a", "night")]
    : [letters("Aa", name)];
}

function tile(h: Messages, name: ParagraphTheme, selected: boolean) {
  const label = capitalized(name);
  return Pressable(h, {
    onPress: ReadingAppearanceMessage.ThemeSelected({ theme: name }),
  })
    .key(name)
    .prop("testID", `reading-appearance-${name}`)
    .prop("accessible", true)
    .prop("role", "button")
    .prop("accessibilityLabel", `${label} theme`)
    .prop(
      "accessibilityHint",
      name === "auto"
        ? "Follows the light or dark setting of your device"
        : undefined,
    )
    .prop("accessibilityState", { selected })
    .style({ width: 74, gap: 6, alignItems: "center" })
    .children(
      h.view
        .style({
          alignSelf: "stretch",
          flexDirection: "row",
          borderRadius: 8,
          overflow: "hidden",
          borderWidth: selected ? 2 : 1,
          borderColor: selected ? theme.ink : theme.rule,
        })
        .children(...sample(h, name)),
      text(h, label, type.caption, selected ? theme.ink : theme.muted),
    );
}

function line(h: Messages, label: string, last = false) {
  return h.view
    .style({
      minHeight: 52,
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      borderBottomWidth: last ? 0 : 1,
      borderColor: theme.rule,
    })
    .key(label);
}

function picker(
  h: Messages,
  options: {
    readonly id: string;
    readonly label: string;
    readonly value: string;
    readonly choices: ReadonlyArray<{
      readonly id: string;
      readonly title: string;
    }>;
    readonly onSelect: (id: string) => ReadingAppearanceMessage | undefined;
  },
) {
  return line(h, options.label).children(
    text(h, options.label),
    nativeButtons(h, {
      id: `reading-appearance-${options.id}`,
      look: "text",
      items: [
        {
          id: options.id,
          title: options.value,
          label: `${options.label}, ${options.value}`,
          menu: [
            {
              items: options.choices.map((choice) => ({
                ...choice,
                checked: choice.title === options.value,
              })),
            },
          ],
        },
      ],
      onSelect: options.onSelect,
    }),
  );
}

function section(h: Messages, name: string) {
  return title(h, name, { ...type.headline, paddingHorizontal: 16 });
}

const cardStyle = (): Native.ViewStyle => ({
  backgroundColor: theme.surface,
  borderRadius: 26,
  paddingHorizontal: 16,
});

export const ReadingAppearancePanel = Native.component({
  name: "ReadingAppearancePanel",
  model: Schema.Struct({ appearance: ReadingAppearance }),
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
    }),
  update: {
    ThemeSelected: ($, { theme }) =>
      changed($, { ...$.model.appearance, theme }).run(
        SetTheme.make({ name: theme }).pipe(Command.asNoop),
      ),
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
  },
  view: (h, { appearance }) => {
    const size = (direction: -1 | 1) => {
      const disabled = appearance.sizeStep === (direction === -1 ? 16 : 32);
      const label = direction === -1 ? "Smaller text" : "Larger text";
      return Pressable(h, {
        props: { disabled },
        onPress: ReadingAppearanceMessage.SizeStepped({ direction }),
      })
        .prop("testID", `reading-appearance-size-${direction}`)
        .prop("accessible", true)
        .prop("role", "button")
        .prop("accessibilityLabel", label)
        .prop("accessibilityHint", "Changes text size by 5 percent")
        .style({
          width: 44,
          minHeight: 44,
          alignItems: "center",
          justifyContent: "center",
        })
        .children(
          symbol(h, direction === -1 ? "minus" : "plus", {
            color: disabled ? theme.muted : theme.ink,
          }),
        );
    };
    return h.scroll
      .prop("testID", "reading-appearance-panel")
      .prop("contentContainerStyle", {
        padding: 16,
        paddingBottom: 40,
        gap: 10,
      })
      .style({ flex: 1, backgroundColor: theme.page })
      .children(
        section(h, "Theme"),
        h.view
          .style({
            ...cardStyle(),
            flexDirection: "row",
            flexWrap: "wrap",
            columnGap: 12,
            rowGap: 14,
            paddingVertical: 20,
          })
          .children(
            ...ParagraphTheme.literals.map((name) =>
              tile(h, name, appearance.theme === name),
            ),
          ),
        section(h, "Text"),
        h.view.style(cardStyle()).children(
          h.view
            .style({
              paddingVertical: 14,
              borderBottomWidth: 1,
              borderColor: theme.rule,
            })
            .children(ReadingAppearancePreview(h, appearance)),
          picker(h, {
            id: "typeface",
            label: "Typeface",
            value: typefaceLabels[appearance.typeface],
            choices: ParagraphTypeface.literals.map((id) => ({
              id,
              title: typefaceLabels[id],
            })),
            onSelect: (id) => {
              const typeface = ParagraphTypeface.literals.find(
                (name) => name === id,
              );
              return typeface
                ? ReadingAppearanceMessage.TypefaceSelected({ typeface })
                : undefined;
            },
          }),
          line(h, "Size").children(
            text(h, "Size"),
            h.view
              .style({ flexDirection: "row", alignItems: "center", gap: 8 })
              .children(
                size(-1),
                text(h, `${appearance.sizeStep * 5}%`, type.body, theme.muted)
                  .prop("testID", "reading-appearance-size")
                  .prop("accessibilityLabel", "Text size")
                  .prop("accessibilityValue", {
                    min: 80,
                    max: 160,
                    now: appearance.sizeStep * 5,
                    text: `${appearance.sizeStep * 5} percent`,
                  }),
                size(1),
              ),
          ),
          picker(h, {
            id: "spacing",
            label: "Spacing",
            value: spacingLabels[appearance.spacing],
            choices: ReadingSpacing.literals.map((spacing) => ({
              id: String(spacing),
              title: spacingLabels[spacing],
            })),
            onSelect: (id) => {
              const spacing = ReadingSpacing.literals.find(
                (value) => String(value) === id,
              );
              return spacing
                ? ReadingAppearanceMessage.SpacingSelected({ spacing })
                : undefined;
            },
          }),
          picker(h, {
            id: "paragraphs",
            label: "Paragraphs",
            value: appearance.indented ? "Indented" : "Spaced",
            choices: [
              { id: "spaced", title: "Spaced" },
              { id: "indented", title: "Indented" },
            ],
            onSelect: (id) =>
              ReadingAppearanceMessage.ParagraphStyleSelected({
                indented: id === "indented",
              }),
          }),
          line(h, "Justify text").children(
            text(h, "Justify text"),
            Switch(h, {
              props: { checked: appearance.justified },
              onToggle: () => ReadingAppearanceMessage.JustificationToggled(),
            })
              .prop("testID", "reading-appearance-justify")
              .prop("accessibilityLabel", "Justify text")
              .style({ alignSelf: "center" }),
          ),
          Pressable(h, {
            onPress: ReadingAppearanceMessage.TextReset(),
          })
            .prop("testID", "reading-appearance-reset text settings")
            .prop("accessible", true)
            .prop("role", "button")
            .prop("accessibilityLabel", "Reset text settings")
            .prop(
              "accessibilityHint",
              "Resets text settings and keeps your theme",
            )
            .style({ minHeight: 52, justifyContent: "center" })
            .children(text(h, "Reset text settings")),
        ),
      );
  },
});
