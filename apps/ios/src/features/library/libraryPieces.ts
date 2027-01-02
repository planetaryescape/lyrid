import type { Native } from "@effect/ui-native";
import { Pressable } from "@effect/ui-native/kit";
import { nativeButtons } from "../../ui/native";
import { symbol, text, title } from "../../ui/pieces";
import { theme } from "../../ui/theme";
import { type } from "../../ui/type";

export function sheetBar<M>(
  h: Native.H<M>,
  options: {
    readonly title: string;
    readonly cancel: {
      readonly id: string;
      readonly label: string;
      readonly disabled?: boolean;
      readonly onPress: M;
    };
    readonly confirm?: {
      readonly id: string;
      readonly label: string;
      readonly disabled?: boolean;
      readonly onPress: M;
    };
  },
) {
  const button = (action: NonNullable<typeof options.confirm>) =>
    nativeButtons(h, {
      id: action.id,
      items: [
        {
          id: action.id,
          title: action.label,
          label: action.label,
          disabled: action.disabled === true,
        },
      ],
      onPress: () => action.onPress,
    });
  return h.view
    .style({
      minHeight: 68,
      paddingHorizontal: 16,
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
    })
    .children(
      h.view
        .style({ minWidth: 80, alignItems: "flex-start" })
        .children(button(options.cancel)),
      h.view
        .style({ flex: 1, alignItems: "center" })
        .children(title(h, options.title, type.headline)),
      h.view
        .style({ minWidth: 80, alignItems: "flex-end" })
        .children(options.confirm !== undefined && button(options.confirm)),
    );
}

export function pillSearch<M>(
  h: Native.H<M>,
  options: {
    readonly id: string;
    readonly value: string;
    readonly placeholder: string;
    readonly onInput: (value: string) => NoInfer<M>;
    readonly onClear: M;
  },
) {
  return h.view
    .style({
      minHeight: 44,
      borderRadius: 22,
      backgroundColor: theme.lit,
      paddingHorizontal: 14,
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
        .style({ flex: 1, minHeight: 44, color: theme.ink, fontSize: 17 })
        .on("input", ({ value }) => options.onInput(value)),
      options.value !== "" &&
        iconButton(h, {
          symbol: "xmark.circle.fill",
          label: "Clear",
          onPress: options.onClear,
        }),
    );
}

export function iconButton<M>(
  h: Native.H<M>,
  options: {
    readonly symbol: string;
    readonly label: string;
    readonly onPress: M;
  },
) {
  return Pressable(h, {
    props: { pressedStyle: { opacity: 0.5 } },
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
    .children(symbol(h, options.symbol, { color: theme.ink }));
}

export function articleRow<M>(
  h: Native.H<M>,
  options: {
    readonly id: string;
    readonly title: string;
    readonly detail: string;
    readonly rating?: number | null;
    readonly note?: string;
    readonly book?: boolean;
    readonly offline?: string | undefined;
    readonly onPress: M;
    readonly onOptions: M;
  },
) {
  const rating = options.rating ?? 0;
  const note = options.note ?? "";
  return h.view
    .key(options.id)
    .style({
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
      borderBottomWidth: 1,
      borderColor: theme.separator,
    })
    .children(
      Pressable(h, {
        props: { pressedStyle: { opacity: 0.55 } },
        onPress: options.onPress,
      })
        .prop("testID", `row-${options.id}`)
        .prop("accessible", true)
        .prop("role", "button")
        .prop(
          "accessibilityLabel",
          [
            options.title,
            rating >= 1 && `Rated ${rating} of 5`,
            options.detail,
            note,
            options.offline,
          ]
            .filter(Boolean)
            .join(", "),
        )
        .style({ flex: 1, paddingVertical: 22 })
        .children(
          h.view.style({ gap: 6 }).children(
            h.view
              .style({ flexDirection: "row", alignItems: "center", gap: 8 })
              .children(
                text(h, options.title, { ...type.rowTitle, flex: 1 }),
                options.book === true &&
                  symbol(h, "chevron.forward", {
                    size: 13,
                    color: theme.chevron,
                  }),
              ),
            rating >= 1 &&
              h.view
                .prop("accessible", true)
                .prop("accessibilityLabel", `Rated ${rating} of 5`)
                .style({ flexDirection: "row", gap: 2 })
                .children(
                  ...[1, 2, 3, 4, 5].map((star) =>
                    symbol(h, star <= rating ? "star.fill" : "star", {
                      size: 12,
                      color: theme.muted,
                    }).key(`star-${star}`),
                  ),
                ),
            options.detail !== "" &&
              text(h, options.detail, type.subheadline, theme.muted),
            note !== "" &&
              text(h, `“${note}”`, type.subheadline, theme.muted).prop(
                "numberOfLines",
                2,
              ),
            options.offline !== undefined &&
              h.view
                .style({ flexDirection: "row", alignItems: "center", gap: 6 })
                .children(
                  symbol(h, "checkmark.circle", {
                    size: 13,
                    color: theme.muted,
                  }),
                  text(h, options.offline, type.footnote, theme.muted),
                ),
          ),
        ),
      iconButton(h, {
        symbol: "ellipsis",
        label: `Options for ${options.title}`,
        onPress: options.onOptions,
      }),
    );
}
