import { Native } from "@effect/ui-native";
import { Alert, Pressable, Switch } from "@effect/ui-native/kit";
import { Effect, Result, Schema } from "effect";
import { Command, type Component, UiSchema } from "effect/ui";
import { ParagraphTheme, ParagraphTypeface } from "../ParagraphView";
import {
  AnswerDepth,
  AnswerLength,
  AnswerLevel,
  AnswerWeb,
  DEFAULT_READING_APPEARANCE,
  DropCap,
  ReadingWidth,
  ReadingAppearance,
  ReadingSpacing,
  resetReadingAppearance,
  stepReadingSize,
} from "./ReadingAppearance";
import { nativeButtons } from "../../ui/native";
import { symbol, text, title } from "../../ui/pieces";
import { colorPair, palettes, SetTheme, theme } from "../../ui/theme";
import { serif, type } from "../../ui/type";
import { ReadingAppearancePreview } from "./ReadingAppearancePreview";
import { loadAppearance, saveAppearance } from "./ReadingAppearanceSession";
import { ReadingSlider } from "./ReadingSlider";

export const ReadingAppearanceMessage = UiSchema.TaggedEnum({
  ThemeSelected: { theme: ParagraphTheme },
  TypefaceSelected: { typeface: ParagraphTypeface },
  SizeStepped: { direction: Schema.Literals([-1, 1]) },
  SpacingSelected: { spacing: ReadingSpacing },
  JustificationToggled: {},
  ParagraphStyleSelected: { indented: Schema.Boolean },
  SizeSet: { sizeStep: Schema.Int },
  WidthSelected: { width: ReadingWidth },
  DropCapSelected: { dropCap: DropCap },
  DropLinesStepped: { direction: Schema.Literals([-1, 1]) },
  PageToggled: { setting: Schema.Literals(["focus", "numbers", "margins"]) },
  AnswersChosen: {
    length: Schema.optionalKey(AnswerLength),
    level: Schema.optionalKey(AnswerLevel),
    depth: Schema.optionalKey(AnswerDepth),
    web: Schema.optionalKey(AnswerWeb),
  },
  Loaded: { appearance: ReadingAppearance },
  Kept: {},
  ResetConfirmed: {},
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
  return $.evolve({ appearance })
    .emit(ReadingAppearanceEvents.Changed({ appearance }))
    .run(SaveAppearance.make({ appearance }));
}

export const SaveAppearance = Command.make(
  "ReadingAppearance.save",
  { args: { appearance: ReadingAppearance } },
  ({ appearance }) =>
    saveAppearance(appearance).pipe(Effect.as(ReadingAppearanceMessage.Kept())),
);

export const LoadAppearance = Command.make("ReadingAppearance.load", {}, () =>
  Effect.map(loadAppearance, (appearance) =>
    ReadingAppearanceMessage.Loaded({ appearance }),
  ),
);

const typefaceLabels = {
  serif: "Serif",
  book: "Book",
  sans: "Sans",
  legible: "Legible",
};
const spacingLabels = { 0.16: "Snug", 0.32: "Even", 0.5: "Airy" };
const widthLabels = { 520: "Narrow", 660: "Even", 800: "Wide" };
const webLabels = { off: "Never", deep: "Deep answers", always: "Always" };
const pageLabels = {
  focus: "Focus on the current paragraph",
  numbers: "Paragraph numbers",
  margins: "Show the margins",
};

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
      borderColor: theme.separator,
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

function choicesPicker<T extends string | number>(
  h: Messages,
  options: {
    readonly id: string;
    readonly label: string;
    readonly value: T;
    readonly choices: ReadonlyArray<T>;
    readonly name: (choice: T) => string;
    readonly onSelect: (choice: T) => ReadingAppearanceMessage;
  },
) {
  return picker(h, {
    id: options.id,
    label: options.label,
    value: options.name(options.value),
    choices: options.choices.map((choice) => ({
      id: String(choice),
      title: options.name(choice),
    })),
    onSelect: (id) => {
      const chosen = options.choices.find((choice) => String(choice) === id);
      return chosen === undefined ? undefined : options.onSelect(chosen);
    },
  });
}

function toggleLine(
  h: Messages,
  options: {
    readonly id: string;
    readonly label: string;
    readonly checked: boolean;
    readonly onToggle: ReadingAppearanceMessage;
    readonly last?: boolean;
  },
) {
  return line(h, options.label, options.last).children(
    text(h, options.label),
    Switch(h, {
      props: { checked: options.checked },
      onToggle: () => options.onToggle,
    })
      .prop("testID", `reading-appearance-${options.id}`)
      .prop("accessibilityLabel", options.label)
      .style({ alignSelf: "center" }),
  );
}

function stepButton(
  h: Messages,
  options: {
    readonly id: string;
    readonly label: string;
    readonly symbol: string;
    readonly disabled: boolean;
    readonly onPress: ReadingAppearanceMessage;
  },
) {
  return Pressable(h, {
    props: { disabled: options.disabled },
    onPress: options.onPress,
  })
    .prop("testID", `reading-appearance-${options.id}`)
    .prop("accessible", true)
    .prop("role", "button")
    .prop("accessibilityLabel", options.label)
    .style({
      width: 44,
      minHeight: 44,
      alignItems: "center",
      justifyContent: "center",
    })
    .children(
      symbol(h, options.symbol, {
        color: options.disabled ? theme.muted : theme.ink,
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
    textOnly: Schema.optionalKey(Schema.Boolean),
    embedded: Schema.optionalKey(Schema.Boolean),
  }),
  events: ReadingAppearanceEvents,
  restore: false,
}).make({
  init: ($) => {
    const next = $.set({
      appearance: $.props.appearance ?? DEFAULT_READING_APPEARANCE,
    });
    return $.props.appearance ? next : next.run(LoadAppearance.make({}));
  },
  update: {
    ThemeSelected: ($, { theme }) =>
      changed($, { ...$.model.appearance, theme }).run(
        SetTheme.make({ name: theme }).pipe(Command.asNoop),
      ),
    TypefaceSelected: ($, { typeface }) =>
      changed($, { ...$.model.appearance, typeface }),
    SizeStepped: ($, { direction }) =>
      changed($, stepReadingSize($.model.appearance, direction)),
    SizeSet: ($, { sizeStep }) =>
      changed($, {
        ...$.model.appearance,
        sizeStep: Math.min(32, Math.max(16, sizeStep)),
      }),
    SpacingSelected: ($, { spacing }) =>
      changed($, { ...$.model.appearance, spacing }),
    WidthSelected: ($, { width }) =>
      changed($, { ...$.model.appearance, width }),
    DropCapSelected: ($, { dropCap }) =>
      changed($, { ...$.model.appearance, dropCap }),
    DropLinesStepped: ($, { direction }) =>
      changed($, {
        ...$.model.appearance,
        dropLines: Math.min(
          5,
          Math.max(2, $.model.appearance.dropLines + direction),
        ),
      }),
    PageToggled: ($, { setting }) =>
      changed($, {
        ...$.model.appearance,
        [setting]: !$.model.appearance[setting],
      }),
    AnswersChosen: ($, { _tag, ...chosen }) =>
      changed($, { ...$.model.appearance, ...chosen }),
    JustificationToggled: ($) =>
      changed($, {
        ...$.model.appearance,
        justified: !$.model.appearance.justified,
      }),
    ParagraphStyleSelected: ($, { indented }) =>
      changed($, { ...$.model.appearance, indented }),
    Loaded: ($, { appearance }) => $.evolve({ appearance }),
    Kept: ($) => $,
    TextReset: ($) =>
      $.run(
        Alert.Alert.make({
          title: "Reset text settings?",
          message:
            "Returns typeface, size, spacing, width, paragraphs and drop cap to their defaults.",
          buttons: [
            { id: "cancel", text: "Cancel", style: "cancel" },
            { id: "reset", text: "Reset", style: "destructive" },
          ],
        }).pipe(
          Command.map((pressed) =>
            Result.getOrUndefined(pressed) === "reset"
              ? ReadingAppearanceMessage.ResetConfirmed()
              : ReadingAppearanceMessage.Kept(),
          ),
        ),
      ),
    ResetConfirmed: ($) =>
      changed($, resetReadingAppearance($.model.appearance)),
  },
  view: (h, { appearance }) => {
    const percent = appearance.sizeStep * 5;
    const card = () => h.view.style(cardStyle());
    const theming = [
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
    ];
    const words = [
      section(h, "Text"),
      card().children(
        h.view
          .style({
            paddingVertical: 14,
            borderBottomWidth: 1,
            borderColor: theme.separator,
          })
          .children(ReadingAppearancePreview(h, appearance)),
        choicesPicker(h, {
          id: "typeface",
          label: "Typeface",
          value: appearance.typeface,
          choices: ParagraphTypeface.literals,
          name: (typeface) => typefaceLabels[typeface],
          onSelect: (typeface) =>
            ReadingAppearanceMessage.TypefaceSelected({ typeface }),
        }),
        line(h, "Size").children(
          text(h, "Size"),
          ReadingSlider(h)
            .prop("testID", "reading-appearance-size")
            .props({
              value: appearance.sizeStep,
              minimum: 16,
              maximum: 32,
              label: "Size",
              valueText: `${percent} percent`,
              tint: colorPair("track"),
            })
            .on("change", ({ value }) =>
              ReadingAppearanceMessage.SizeSet({
                sizeStep: Math.round(value),
              }),
            )
            .style({ width: 190, height: 44 }),
        ),
        choicesPicker(h, {
          id: "spacing",
          label: "Spacing",
          value: appearance.spacing,
          choices: ReadingSpacing.literals,
          name: (spacing) => spacingLabels[spacing],
          onSelect: (spacing) =>
            ReadingAppearanceMessage.SpacingSelected({ spacing }),
        }),
        choicesPicker(h, {
          id: "width",
          label: "Width",
          value: appearance.width,
          choices: ReadingWidth.literals,
          name: (width) => widthLabels[width],
          onSelect: (width) =>
            ReadingAppearanceMessage.WidthSelected({ width }),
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
        toggleLine(h, {
          id: "justify",
          label: "Justify text",
          checked: appearance.justified,
          onToggle: ReadingAppearanceMessage.JustificationToggled(),
        }),
        choicesPicker(h, {
          id: "drop-cap",
          label: "Drop cap",
          value: appearance.dropCap,
          choices: DropCap.literals,
          name: capitalized,
          onSelect: (dropCap) =>
            ReadingAppearanceMessage.DropCapSelected({ dropCap }),
        }),
        appearance.dropCap !== "off" &&
          line(h, "Drop cap height").children(
            text(h, `Drop cap height: ${appearance.dropLines} lines`),
            h.view.style({ flexDirection: "row" }).children(
              stepButton(h, {
                id: "drop-lines--1",
                label: "Shorter drop cap",
                symbol: "minus",
                disabled: appearance.dropLines === 2,
                onPress: ReadingAppearanceMessage.DropLinesStepped({
                  direction: -1,
                }),
              }),
              stepButton(h, {
                id: "drop-lines-1",
                label: "Taller drop cap",
                symbol: "plus",
                disabled: appearance.dropLines === 5,
                onPress: ReadingAppearanceMessage.DropLinesStepped({
                  direction: 1,
                }),
              }),
            ),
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
    ];
    const pages = [
      section(h, "Page"),
      card().children(
        ...(["focus", "numbers", "margins"] as const).map((setting) =>
          toggleLine(h, {
            id: setting,
            label: pageLabels[setting],
            checked: appearance[setting],
            onToggle: ReadingAppearanceMessage.PageToggled({ setting }),
            last: setting === "margins",
          }),
        ),
      ),
      section(h, "Answers"),
      card().children(
        choicesPicker(h, {
          id: "length",
          label: "Length",
          value: appearance.length,
          choices: AnswerLength.literals,
          name: capitalized,
          onSelect: (length) =>
            ReadingAppearanceMessage.AnswersChosen({ length }),
        }),
        choicesPicker(h, {
          id: "level",
          label: "Reading level",
          value: appearance.level,
          choices: AnswerLevel.literals,
          name: capitalized,
          onSelect: (level) =>
            ReadingAppearanceMessage.AnswersChosen({ level }),
        }),
        choicesPicker(h, {
          id: "depth",
          label: "Depth",
          value: appearance.depth,
          choices: AnswerDepth.literals,
          name: capitalized,
          onSelect: (depth) =>
            ReadingAppearanceMessage.AnswersChosen({ depth }),
        }),
        choicesPicker(h, {
          id: "web",
          label: "Search the web",
          value: appearance.web,
          choices: AnswerWeb.literals,
          name: (web) => webLabels[web],
          onSelect: (web) => ReadingAppearanceMessage.AnswersChosen({ web }),
        }),
      ),
    ];
    const content = [
      ...theming,
      ...words,
      ...(h.props.textOnly === true ? [] : pages),
    ];
    if (h.props.embedded === true)
      return h.view
        .prop("testID", "reading-appearance-panel")
        .style({ gap: 10 })
        .children(...content);
    return h.scroll
      .prop("testID", "reading-appearance-panel")
      .prop("contentContainerStyle", {
        padding: 16,
        paddingBottom: 40,
        gap: 10,
      })
      .style({ flex: 1, backgroundColor: theme.page })
      .children(...content);
  },
});

/**
 * The Theme and Text sections, for Settings > Reading. Loads and saves by
 * itself; put it inside a scrolling screen.
 */
export function textSettings<Msg>(h: Native.H<Msg>, key: string) {
  return ReadingAppearancePanel(h, {
    key,
    props: { textOnly: true, embedded: true },
  });
}
