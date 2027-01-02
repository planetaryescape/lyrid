import type { Native } from "@effect/ui-native";
import { Button, Pressable } from "@effect/ui-native/kit";
import { tabBarClearance } from "../ui/pieces";
import { theme } from "../ui/theme";
import { type } from "../ui/type";
import { SafeArea } from "../ui/safeArea";

export const colors = {
  get paper() {
    return theme.page;
  },
  get ink() {
    return theme.ink;
  },
  get soft() {
    return theme.muted;
  },
  get line() {
    return theme.rule;
  },
  get alert() {
    return theme.loud;
  },
};

export const inputStyle = {
  padding: 14,
  borderWidth: 1,
  get borderColor() {
    return theme.rule;
  },
  get backgroundColor() {
    return theme.surface;
  },
  borderRadius: 6,
  get color() {
    return theme.ink;
  },
  fontSize: 17,
};

export function heading<M>(h: Native.H<M>, text: string) {
  return h.text
    .prop("role", "heading")
    .style({ color: colors.ink, ...type.largeTitle })
    .children(text);
}

export function section<M>(h: Native.H<M>, text: string) {
  return h.text
    .prop("role", "heading")
    .style({ color: colors.ink, ...type.headline })
    .children(text);
}

export function body<M>(h: Native.H<M>, text: string) {
  return h.text
    .style({ color: colors.ink, fontSize: 17, lineHeight: 25 })
    .children(text);
}

export function caption<M>(h: Native.H<M>, text: string) {
  return h.text
    .style({ color: colors.soft, fontSize: 14, lineHeight: 20 })
    .children(text);
}

export function alert<M>(h: Native.H<M>, text: string) {
  return h.text
    .prop("role", "alert")
    .prop("accessibilityLiveRegion", "polite")
    .style({ color: colors.alert, fontSize: 16, lineHeight: 22 })
    .children(text);
}

export function button<M>(
  h: Native.H<M>,
  label: string,
  onActivate: M,
  options: {
    readonly primary?: boolean;
    readonly disabled?: boolean;
    readonly danger?: boolean;
  } = {},
) {
  return Button(h, {
    props: {
      label,
      tint: options.danger === true ? colors.alert : colors.ink,
      disabled: options.disabled === true,
      ...(options.primary === true ? {} : { bezel: "plain" as const }),
    },
    onActivate,
  });
}

/** A tappable list row with a title and up to two lines of detail. */
export function row<M>(
  h: Native.H<M>,
  options: {
    readonly id: string;
    readonly title: string;
    readonly detail?: string;
    readonly note?: string;
    readonly onPress: M;
  },
) {
  return Pressable(h, {
    props: { pressedStyle: { opacity: 0.7 } },
    onPress: options.onPress,
  })
    .key(options.id)
    .prop("testID", `row-${options.id}`)
    .prop("accessible", true)
    .prop("role", "button")
    .prop(
      "accessibilityLabel",
      [options.title, options.note, options.detail].filter(Boolean).join(", "),
    )
    .style({
      paddingVertical: 14,
      gap: 6,
      borderBottomWidth: 1,
      borderColor: colors.line,
    })
    .children(
      options.note !== undefined && caption(h, options.note),
      h.text
        .style({ color: colors.ink, ...type.rowTitle })
        .children(options.title),
      options.detail !== undefined &&
        h.text
          .prop("numberOfLines", 2)
          .style({ color: colors.soft, fontSize: 15, lineHeight: 21 })
          .children(options.detail),
    );
}

/** Paper background with safe area. Put a `scrollBody` inside it. */
export function page<M>(h: Native.H<M>) {
  return SafeArea(h).style({ flex: 1, backgroundColor: colors.paper });
}

export function scrollBody<M>(h: Native.H<M>) {
  return h.scroll
    .prop("automaticallyAdjustKeyboardInsets", true)
    .keyboardShouldPersistTaps("handled")
    .prop("contentContainerStyle", {
      padding: 24,
      paddingBottom: tabBarClearance,
      gap: 18,
    })
    .style({ flex: 1 });
}
