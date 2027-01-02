import type { Native } from "@effect/ui-native";
import {
  ActivityIndicator,
  Modal,
  Pressable,
  SFSymbol,
  Switch,
} from "@effect/ui-native/kit";
import { type BarItem, nativeButtons, sheetSize } from "./native";
import { actionColor, theme } from "./theme";
import { insets } from "./insets";
import { type } from "./type";
import { SafeArea } from "./safeArea";

/** From the screen edge, so it includes the home indicator. */
export const tabBarClearance = 130;

export function screen<M>(h: Native.H<M>) {
  return SafeArea(h).style({ flex: 1, backgroundColor: theme.page });
}

/** A screen whose scrolling content runs to the bottom edge; `topBar` keeps the top inset. */
export function sheetScreen<M>(h: Native.H<M>) {
  const { bottom, left, right } = insets();
  return h.view.style({
    flex: 1,
    backgroundColor: theme.page,
    paddingBottom: bottom,
    paddingLeft: left,
    paddingRight: right,
  });
}

export function edgeScreen<M>(h: Native.H<M>) {
  return h.view.style({ flex: 1, backgroundColor: theme.page });
}

export function screenScroll<M>(
  h: Native.H<M>,
  options: { readonly gap?: number } = {},
) {
  return h.scroll
    .prop("automaticallyAdjustKeyboardInsets", true)
    .keyboardShouldPersistTaps("handled")
    .prop("keyboardDismissMode", "interactive")
    .prop("contentContainerStyle", {
      paddingHorizontal: 24,
      paddingTop: 6,
      paddingBottom: tabBarClearance,
      gap: options.gap ?? 0,
    })
    .style({ flex: 1 });
}

export function text<M>(
  h: Native.H<M>,
  words: string,
  style: Native.TextStyle = type.body,
  color: Native.Color = theme.ink,
) {
  return h.text.style({ color, ...style }).children(words);
}

export function title<M>(
  h: Native.H<M>,
  words: string,
  style: Native.TextStyle = type.heading,
) {
  return text(h, words, style).prop("role", "heading");
}

export function sectionLabel<M>(h: Native.H<M>, words: string) {
  return text(h, words, type.label, theme.muted).prop("role", "heading");
}

export function symbol<M>(
  h: Native.H<M>,
  name: string,
  options: { readonly size?: number; readonly color?: Native.Color } = {},
) {
  const size = options.size ?? 17;
  return SFSymbol(h, {
    props: { name, size, tint: options.color ?? theme.ink },
  }).style({ width: size * 1.35, height: size * 1.35 });
}

export function topBar<M>(
  h: Native.H<M>,
  options: {
    readonly title?: string;
    readonly large?: boolean;
    readonly back?: M;
    readonly leading?: ReadonlyArray<BarItem>;
    readonly trailing?: ReadonlyArray<BarItem>;
    readonly onPress?: (id: string) => NoInfer<M> | undefined;
    readonly onSelect?: (id: string) => NoInfer<M> | undefined;
  },
) {
  const { back, large } = options;
  const leading: ReadonlyArray<BarItem> = [
    ...(back === undefined
      ? []
      : [{ id: "back", symbol: "chevron.backward", label: "Back" }]),
    ...(options.leading ?? []),
  ];
  const side = (id: string, items: ReadonlyArray<BarItem>, end: boolean) =>
    h.view
      .style({ minWidth: 44, alignItems: end ? "flex-end" : "flex-start" })
      .children(
        items.length > 0 &&
          nativeButtons(h, {
            id,
            items,
            onPress: (pressed) =>
              pressed === "back" && back !== undefined
                ? back
                : options.onPress?.(pressed),
            ...(options.onSelect === undefined
              ? {}
              : { onSelect: options.onSelect }),
          }),
      );
  return SafeArea(h).children(
    h.view
      .style({
        minHeight: 53,
        paddingBottom: 8,
        paddingHorizontal: 16,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 8,
      })
      .children(
        side("bar-leading", leading, false),
        h.view
          .style({ flex: 1, alignItems: "center" })
          .children(
            !large &&
              options.title !== undefined &&
              title(h, options.title, type.headline).prop("numberOfLines", 1),
          ),
        side("bar-trailing", options.trailing ?? [], true),
      ),
    large &&
      options.title !== undefined &&
      title(h, options.title, { ...type.largeTitle, paddingHorizontal: 16 }),
  );
}

interface ButtonOptions<M> {
  readonly label: string;
  readonly onPress: M;
  readonly disabled?: boolean;
  readonly danger?: boolean;
}

function pressable<M>(
  h: Native.H<M>,
  options: ButtonOptions<M>,
  opacity: number,
) {
  return Pressable(h, {
    props: {
      disabled: options.disabled === true,
      pressedStyle: { opacity },
    },
    onPress: options.onPress,
  })
    .prop("accessible", true)
    .prop("role", "button")
    .prop("accessibilityLabel", options.label);
}

function boxButton<M>(
  h: Native.H<M>,
  options: ButtonOptions<M>,
  primary: boolean,
) {
  const filled = primary && options.disabled !== true;
  return pressable(h, options, 0.7)
    .style({
      minHeight: 46,
      paddingHorizontal: 20,
      paddingVertical: 8,
      borderRadius: 6,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: filled ? theme.ink : theme.chip,
    })
    .children(
      text(
        h,
        options.label,
        { ...type.button, textAlign: "center" },
        actionColor(
          options.disabled,
          options.danger,
          filled ? theme.page : theme.soft,
        ),
      ),
    );
}

export const filledButton = <M>(h: Native.H<M>, options: ButtonOptions<M>) =>
  boxButton(h, options, true);
export const quietButton = <M>(h: Native.H<M>, options: ButtonOptions<M>) =>
  boxButton(h, options, false);

export function textButton<M>(h: Native.H<M>, options: ButtonOptions<M>) {
  return pressable(h, options, 0.55)
    .style({ minHeight: 44, justifyContent: "center", alignSelf: "flex-start" })
    .children(
      text(
        h,
        options.label,
        type.subheadline,
        actionColor(options.disabled, options.danger, theme.soft),
      ),
    );
}

export function hairline<M>(h: Native.H<M>) {
  return h.view.style({ height: 1, backgroundColor: theme.separator });
}

/** A plain list row on the page with a hairline under it. */
export function hairlineRow<M>(
  h: Native.H<M>,
  options: {
    readonly id: string;
    readonly title: string;
    readonly detail?: string;
    readonly onPress: M;
  },
) {
  return Pressable(h, {
    props: { pressedStyle: { opacity: 0.55 } },
    onPress: options.onPress,
  })
    .key(options.id)
    .prop("testID", `row-${options.id}`)
    .prop("accessible", true)
    .prop("role", "button")
    .prop(
      "accessibilityLabel",
      [options.title, options.detail].filter(Boolean).join(", "),
    )
    .style({
      paddingVertical: 18,
      gap: 6,
      borderBottomWidth: 1,
      borderColor: theme.separator,
    })
    .children(
      text(h, options.title, type.rowTitle),
      options.detail !== undefined &&
        text(h, options.detail, type.subheadline, theme.muted),
    );
}

export interface GroupRow<M> {
  readonly id: string;
  readonly title: string;
  readonly detail?: string;
  readonly value?: string;
  readonly symbol?: string;
  readonly danger?: boolean;
  readonly onPress?: M;
}

/** An inset grouped list, as in Settings. Put the screen's page color behind it. */
export function group<M>(
  h: Native.H<M>,
  options: {
    readonly id: string;
    readonly header?: string;
    readonly footer?: string;
    readonly rows: ReadonlyArray<GroupRow<M>>;
  },
) {
  const row = (item: GroupRow<M>, last: boolean) => {
    const inner = [
      item.symbol !== undefined &&
        h.view
          .style({ width: 30, alignItems: "center" })
          .children(symbol(h, item.symbol, { size: 20 })),
      h.view
        .style({
          flex: 1,
          minHeight: 52,
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          marginRight: 16,
          paddingVertical: 10,
          borderBottomWidth: last ? 0 : 1,
          borderColor: theme.separator,
        })
        .children(
          h.view
            .style({ flex: 1, gap: 2 })
            .children(
              text(
                h,
                item.title,
                type.body,
                item.danger ? theme.loud : theme.ink,
              ),
              item.detail !== undefined &&
                text(h, item.detail, type.subheadline, theme.muted),
            ),
          item.value !== undefined &&
            text(h, item.value, type.body, theme.muted),
          item.onPress !== undefined &&
            symbol(h, "chevron.right", { size: 13, color: theme.chevron }),
        ),
    ];
    const style: Native.ViewStyle = {
      flexDirection: "row",
      alignItems: "center",
      gap: 14,
      paddingLeft: 16,
    };
    const label = [item.title, item.value, item.detail]
      .filter(Boolean)
      .join(", ");
    return item.onPress === undefined
      ? h.view
          .key(item.id)
          .style(style)
          .children(...inner)
      : Pressable(h, {
          props: { pressedStyle: { backgroundColor: theme.lit } },
          onPress: item.onPress,
        })
          // A label changed in place was read as the test ID, so remount.
          .key(`${item.id}:${label}`)
          .prop("testID", `row-${item.id}`)
          .prop("accessible", true)
          .prop("role", "button")
          .prop("accessibilityLabel", label)
          .style(style)
          .children(...inner);
  };
  return h.view
    .key(options.id)
    .style({ gap: 8 })
    .children(
      options.header !== undefined &&
        title(h, options.header, { ...type.headline, paddingHorizontal: 16 }),
      h.view
        .style({
          backgroundColor: theme.surface,
          borderRadius: 26,
          overflow: "hidden",
        })
        .children(
          ...options.rows.map((item, at) =>
            row(item, at === options.rows.length - 1),
          ),
        ),
      options.footer !== undefined &&
        text(
          h,
          options.footer,
          { ...type.footnote, paddingHorizontal: 16 },
          theme.muted,
        ),
    );
}

const box = (): Native.ViewStyle => ({
  backgroundColor: theme.surface,
  borderWidth: 1,
  borderColor: theme.rule,
});

export function field<M>(
  h: Native.H<M>,
  options: {
    readonly id: string;
    readonly label: string;
    readonly value: string;
    readonly placeholder?: string;
    readonly multiline?: boolean;
    readonly secure?: boolean;
    readonly editable?: boolean;
    readonly onInput: (value: string) => NoInfer<M>;
    readonly onSubmit?: M;
  },
) {
  const submit = options.onSubmit;
  let input = h.input
    .key(options.id)
    .prop("testID", options.id)
    .prop("value", options.value)
    .prop("placeholder", options.placeholder ?? "")
    .prop("placeholderTextColor", theme.muted)
    .prop("multiline", options.multiline === true)
    .prop("secureTextEntry", options.secure === true)
    .prop("editable", options.editable !== false)
    .prop("accessibilityLabel", options.label)
    .on("input", ({ value }) => options.onInput(value));
  if (submit !== undefined) input = input.on("submit", () => submit);

  return h.view.style({ gap: 8 }).children(
    text(h, options.label, type.subheadline, theme.soft),
    input.style({
      ...box(),
      borderRadius: 6,
      paddingHorizontal: 14,
      paddingVertical: 12,
      minHeight: options.multiline === true ? 120 : 48,
      color: theme.ink,
      fontSize: 17,
    }),
  );
}

export function searchField<M>(
  h: Native.H<M>,
  options: {
    readonly id: string;
    readonly value: string;
    readonly placeholder: string;
    readonly onInput: (value: string) => NoInfer<M>;
    readonly onClear: M;
    readonly onSubmit?: M;
  },
) {
  let input = h.input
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
    .style({ flex: 1, minHeight: 48, color: theme.ink, fontSize: 17 });
  const submit = options.onSubmit;
  if (submit !== undefined) input = input.on("submit", () => submit);
  return h.view
    .style({
      ...box(),
      borderRadius: 10,
      paddingHorizontal: 14,
      minHeight: 50,
      flexDirection: "row",
      alignItems: "center",
      gap: 10,
    })
    .children(
      symbol(h, "magnifyingglass", { color: theme.muted }),
      input,
      options.value !== "" &&
        textButton(h, { label: "Clear", onPress: options.onClear }),
    );
}

export function emptyState<M>(
  h: Native.H<M>,
  options: {
    readonly symbol: string;
    readonly title: string;
    readonly detail?: string;
    readonly action?: { readonly label: string; readonly onPress: M };
  },
) {
  return h.view
    .style({
      alignItems: "center",
      gap: 12,
      paddingHorizontal: 24,
      paddingVertical: 40,
    })
    .children(
      symbol(h, options.symbol, { size: 40, color: theme.muted }),
      title(h, options.title, { ...type.title2, textAlign: "center" }),
      options.detail !== undefined &&
        text(
          h,
          options.detail,
          { ...type.subheadline, textAlign: "center" },
          theme.muted,
        ),
      options.action !== undefined && filledButton(h, options.action),
    );
}

export function problem<M>(
  h: Native.H<M>,
  message: string,
  retry?: { readonly onPress: M; readonly disabled?: boolean },
) {
  return h.view.style({ gap: 4 }).children(
    h.view
      .style({
        borderLeftWidth: 2,
        borderColor: theme.pencil,
        paddingLeft: 12,
      })
      .children(
        text(h, message, type.subheadline)
          .prop("role", "alert")
          .prop("accessibilityLiveRegion", "polite"),
      ),
    retry !== undefined && textButton(h, { label: "Try again", ...retry }),
  );
}

export function loading<M>(h: Native.H<M>, label: string) {
  return h.view
    .style({
      flexDirection: "row",
      alignItems: "center",
      gap: 10,
      paddingVertical: 12,
    })
    .children(
      ActivityIndicator(h, { props: { color: theme.muted } }),
      text(h, label, type.subheadline, theme.muted),
    );
}

/** A switch centered in its row; React Native's own sits at the top. */
export function toggle<M>(
  h: Native.H<M>,
  options: {
    readonly label: string;
    readonly checked: boolean;
    readonly disabled?: boolean;
    readonly onToggle: (checked: boolean) => NoInfer<M>;
  },
) {
  return Switch(h, {
    props: {
      checked: options.checked,
      disabled: options.disabled === true,
      trackColor: { true: theme.ink },
    },
    onToggle: ({ checked }) => options.onToggle(checked),
  })
    .prop("accessibilityLabel", options.label)
    .style({ alignSelf: "center" });
}

/**
 * A system sheet with a grabber, half height unless `size` is `"full"`.
 * `button` puts Done on the right (default), Close on the left, or neither.
 * Render it only while it is open.
 */
export function sheet<M>(
  h: Native.H<M>,
  options: {
    readonly title: string;
    readonly onClose: M;
    readonly size?: "half" | "full";
    readonly button?: "done" | "close" | "none";
    readonly children: ReadonlyArray<Native.NoTextInput<M>>;
  },
) {
  const button = options.button ?? "done";
  const label = button === "close" ? "Close" : "Done";
  const side = (end: boolean) =>
    h.view
      .style({ width: 80, alignItems: end ? "flex-end" : "flex-start" })
      .children(
        button === (end ? "done" : "close") &&
          nativeButtons(h, {
            id: `sheet-${button}`,
            items: [{ id: button, title: label, label }],
            onPress: () => options.onClose,
          }),
      );
  return Modal(h, {
    presentationStyle: "pageSheet",
    animationType: "slide",
    allowSwipeDismissal: true,
    onRequestClose: options.onClose,
  }).children(
    h.view.style({ flex: 1, backgroundColor: theme.page }).children(
      sheetSize(h, options.size ?? "half"),
      h.view
        .style({
          paddingTop: 14,
          paddingBottom: 12,
          paddingHorizontal: 14,
          minHeight: 71,
          flexDirection: "row",
          alignItems: "center",
        })
        .children(
          side(false),
          h.view
            .style({ flex: 1, alignItems: "center" })
            .children(title(h, options.title, type.headline)),
          side(true),
        ),
      screenScroll(h, { gap: 16 }).children(...options.children),
    ),
  );
}
