import type { Native } from "@effect/ui-native";
import { Modal, PlatformColor, Pressable } from "@effect/ui-native/kit";
import { nativeButtons } from "../../ui/native";
import { screenScroll, symbol, text, title } from "../../ui/pieces";
import { actionColor, colorPair, currentTheme, theme } from "../../ui/theme";
import { serif, type } from "../../ui/type";

export type Child<M> = Native.NoTextInput<M, never>;

function adaptive(light: string, dark: string): Native.Color {
  const name = currentTheme();
  if (name === "auto") return PlatformColor.dynamic({ light, dark });
  return name === "dusk" || name === "night" || name === "ink" ? dark : light;
}

const rgba = (hex: string, opacity: number) =>
  `rgba(${[1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16)).join(", ")}, ${opacity})`;

export function inkAt(opacity: number): Native.Color {
  const ink = colorPair("ink");
  return currentTheme() === "auto"
    ? PlatformColor.dynamic({
        light: rgba(ink.light, opacity),
        dark: rgba(ink.dark, opacity),
      })
    : rgba(ink.light, opacity);
}

export const penColor = () => adaptive("#3b63d9", "#7d9cf5");

export function markColor(
  name: string | null | undefined,
  underline: boolean,
): Native.Color {
  const chosen = name ?? (underline ? "cobalt" : "yellow");
  if (chosen === "green") {
    return adaptive("rgba(120,200,112,0.4)", "rgba(120,200,112,0.26)");
  }
  if (chosen === "blue") {
    return adaptive("rgba(110,165,240,0.38)", "rgba(110,165,240,0.28)");
  }
  if (chosen === "pink") {
    return adaptive("rgba(240,130,180,0.36)", "rgba(240,130,180,0.26)");
  }
  if (chosen === "purple") {
    return adaptive("rgba(170,130,220,0.36)", "rgba(170,130,220,0.26)");
  }
  if (chosen === "cobalt") return penColor();
  if (chosen === "vermilion") return adaptive("#d1492b", "#ec7556");
  if (chosen === "forest") return adaptive("#2f7d47", "#62b07a");
  if (chosen === "graphite") return adaptive("#555555", "#b5b0ab");
  return adaptive("rgba(246,205,72,0.45)", "rgba(246,205,72,0.26)");
}

export const longDate = (timestamp: number) =>
  new Date(timestamp).toLocaleDateString(undefined, {
    day: "numeric",
    month: "long",
    year: "numeric",
  });

export const groupDay = (timestamp: number) =>
  new Date(timestamp).toLocaleDateString(undefined, {
    day: "2-digit",
    month: "short",
  });

export function stamp(timestamp: number): string {
  const date = new Date(timestamp);
  const day = date.toLocaleDateString(undefined, {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
  const time = date.toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  });
  return `${day} at ${time}`;
}

export function quoteText<M>(h: Native.H<M>, words: string, lines?: number) {
  return text(
    h,
    words,
    { fontFamily: serif, fontSize: 15, lineHeight: 20, fontStyle: "italic" },
    theme.muted,
  ).prop("numberOfLines", lines);
}

export function penned<M>(
  h: Native.H<M>,
  words: string,
  style: Native.TextStyle = type.body,
) {
  return h.view
    .style({ borderLeftWidth: 2, borderColor: penColor(), paddingLeft: 10 })
    .children(text(h, words, style));
}

export function symbolLine<M>(
  h: Native.H<M>,
  name: string,
  words: string,
  style: Native.TextStyle = type.caption,
  color: Native.Color = theme.muted,
) {
  return h.view
    .style({ flexDirection: "row", alignItems: "center", gap: 6 })
    .children(
      symbol(h, name, { size: style.fontSize ?? 12, color }),
      text(h, words, { ...style, flexShrink: 1 }, color),
    );
}

export function deskButton<M>(
  h: Native.H<M>,
  options: {
    readonly label: string;
    readonly symbol?: string;
    readonly onPress: M;
    readonly primary?: boolean;
    readonly danger?: boolean;
    readonly disabled?: boolean;
  },
) {
  const off = options.disabled === true;
  const filled = options.primary === true && !off;
  const color = actionColor(
    off,
    options.danger,
    filled ? theme.page : theme.soft,
  );
  return Pressable(h, {
    props: { disabled: off, pressedStyle: { opacity: 0.7 } },
    onPress: options.onPress,
  })
    .prop("accessible", true)
    .prop("role", "button")
    .prop("accessibilityLabel", options.label)
    .style({
      minHeight: 46,
      paddingHorizontal: 20,
      paddingVertical: 8,
      borderRadius: 6,
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "center",
      gap: 8,
      backgroundColor: filled ? theme.ink : theme.chip,
    })
    .children(
      options.symbol !== undefined &&
        symbol(h, options.symbol, { size: 15, color }),
      text(h, options.label, type.button, color),
    );
}

export function iconButton<M>(
  h: Native.H<M>,
  options: {
    readonly symbol: string;
    readonly label: string;
    readonly onPress: M;
    readonly disabled?: boolean;
  },
) {
  return Pressable(h, {
    props: {
      disabled: options.disabled === true,
      pressedStyle: { opacity: 0.55 },
    },
    onPress: options.onPress,
  })
    .prop("accessible", true)
    .prop("role", "button")
    .prop("accessibilityLabel", options.label)
    .style({
      width: 44,
      height: 44,
      alignItems: "center",
      justifyContent: "center",
    })
    .children(
      symbol(h, options.symbol, {
        color: options.disabled === true ? theme.muted : theme.ink,
      }),
    );
}

export function capsuleSearch<M>(
  h: Native.H<M>,
  options: {
    readonly id: string;
    readonly value: string;
    readonly placeholder: string;
    readonly busy?: string;
    readonly onInput: (value: string) => NoInfer<M>;
    readonly onClear: M;
  },
) {
  return h.view
    .style({
      flex: 1,
      minHeight: 44,
      paddingHorizontal: 14,
      borderRadius: 22,
      backgroundColor: theme.chip,
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
    })
    .children(
      symbol(h, "magnifyingglass", { color: theme.muted }),
      h.input
        .key(options.id)
        .prop("testID", options.id)
        .prop("value", options.value)
        .prop("placeholder", options.placeholder)
        .prop("placeholderTextColor", theme.muted)
        .prop("accessibilityLabel", options.placeholder)
        .prop("autoCapitalize", "none")
        .prop("autoCorrect", false)
        .prop("returnKeyType", "search")
        .on("input", ({ value }) => options.onInput(value))
        .style({ flex: 1, minHeight: 44, color: theme.ink, fontSize: 17 }),
      options.value === "" &&
        options.busy !== undefined &&
        h.view
          .style({
            position: "absolute",
            right: 14,
            top: 0,
            bottom: 0,
            justifyContent: "center",
          })
          .children(text(h, options.busy, type.caption, theme.muted)),
      h.view
        .style({
          width: 44,
          height: 44,
          alignItems: "center",
          justifyContent: "center",
        })
        .children(
          options.value !== "" &&
            iconButton(h, {
              symbol: "xmark.circle.fill",
              label: "Clear search",
              onPress: options.onClear,
            }),
        ),
    );
}

export function editorSheet<M>(
  h: Native.H<M>,
  options: {
    readonly title: string;
    readonly closeTitle: string;
    readonly onClose: M;
    readonly dismissible: boolean;
    readonly save?: {
      readonly disabled: boolean;
      readonly onPress: M;
    };
    readonly children: ReadonlyArray<Child<M>>;
  },
) {
  const save = options.save;
  return Modal(h, {
    presentationStyle: "pageSheet",
    animationType: "slide",
    allowSwipeDismissal: options.dismissible,
    onRequestClose: options.onClose,
  }).children(
    h.view.style({ flex: 1, backgroundColor: theme.page }).children(
      h.view
        .style({
          minHeight: 70,
          paddingHorizontal: 16,
          flexDirection: "row",
          alignItems: "center",
        })
        .children(
          h.view.style({ width: 84, alignItems: "flex-start" }).children(
            nativeButtons(h, {
              id: "sheet-close",
              items: [
                {
                  id: "close",
                  title: options.closeTitle,
                  label: options.closeTitle,
                },
              ],
              onPress: () => options.onClose,
            }),
          ),
          h.view
            .style({ flex: 1, alignItems: "center" })
            .children(title(h, options.title, type.headline)),
          h.view.style({ width: 84, alignItems: "flex-end" }).children(
            save !== undefined &&
              nativeButtons(h, {
                id: "sheet-save",
                items: [
                  {
                    id: "save",
                    title: "Save",
                    label: "Save",
                    disabled: save.disabled,
                  },
                ],
                onPress: () => save.onPress,
              }),
          ),
        ),
      screenScroll(h, { gap: 18 }).children(...options.children),
    ),
  );
}

export function formSection<M>(
  h: Native.H<M>,
  options: {
    readonly id: string;
    readonly header?: string;
    readonly rows: ReadonlyArray<Child<M>>;
  },
) {
  const rows = options.rows.filter((row) => row !== false);
  return h.view
    .key(options.id)
    .style({ gap: 8 })
    .children(
      options.header !== undefined &&
        title(h, options.header, {
          ...type.headline,
          paddingHorizontal: 16,
          color: theme.muted,
        }),
      h.view
        .style({
          backgroundColor: theme.surface,
          borderRadius: 26,
          paddingHorizontal: 16,
          paddingVertical: 4,
        })
        .children(
          ...rows.map((row, at) =>
            h.view
              .key(`${options.id}-${at}`)
              .style({
                paddingVertical: 12,
                gap: 8,
                borderBottomWidth: at === rows.length - 1 ? 0 : 1,
                borderColor: theme.separator,
              })
              .children(row),
          ),
        ),
    );
}
