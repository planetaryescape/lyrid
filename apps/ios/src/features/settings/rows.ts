import type { Native } from "@effect/ui-native";
import { Pressable, Switch } from "@effect/ui-native/kit";
import { type MenuSection, nativeButtons } from "../../ui/native";
import { screenScroll, symbol, tabBarClearance, text } from "../../ui/pieces";
import { actionColor, theme } from "../../ui/theme";
import { type } from "../../ui/type";

/** `headed` is for a page that starts with a section heading. */
export function formScroll<M>(h: Native.H<M>, headed = false) {
  return screenScroll(h).prop("contentContainerStyle", {
    paddingHorizontal: 16,
    paddingTop: headed ? 10 : 36,
    paddingBottom: tabBarClearance,
    gap: 36,
  });
}

export function section<M>(
  h: Native.H<M>,
  options: {
    readonly id: string;
    readonly header?: string;
    readonly footer?: string;
  },
  cells: ReadonlyArray<ReturnType<typeof cell<M>> | false>,
) {
  const shown = cells.filter((item) => item !== false);
  return h.view
    .key(options.id)
    .style({ gap: 8, marginBottom: options.footer === undefined ? 0 : -14 })
    .children(
      options.header !== undefined &&
        text(h, options.header, {
          ...type.headline,
          paddingHorizontal: 16,
        }).prop("role", "heading"),
      shown.length > 0 &&
        h.view
          .style({
            backgroundColor: theme.surface,
            borderRadius: 26,
            paddingHorizontal: 16,
          })
          .children(
            ...shown.map((item, at) =>
              h.view
                .key(`${options.id}-${at}`)
                .style({
                  borderBottomWidth: at === shown.length - 1 ? 0 : 1,
                  borderColor: theme.separator,
                })
                .children(item),
            ),
          ),
      options.footer !== undefined && footnote(h, options.footer),
    );
}

export function footnote<M>(h: Native.H<M>, words: string) {
  return text(
    h,
    words,
    { ...type.footnote, paddingHorizontal: 16 },
    theme.muted,
  );
}

const line: Native.ViewStyle = {
  minHeight: 52,
  paddingVertical: 10,
  flexDirection: "row",
  alignItems: "center",
  gap: 14,
};

export function cell<M>(h: Native.H<M>) {
  return h.view.style({ paddingVertical: 14, gap: 8 });
}

export function infoCell<M>(h: Native.H<M>, title: string, value?: string) {
  return h.view
    .style(line)
    .children(
      text(h, title, { ...type.body, flex: 1 }),
      value !== undefined && text(h, value, type.body, theme.muted),
    );
}

export function pressCell<M>(
  h: Native.H<M>,
  options: {
    readonly id: string;
    readonly testID?: string;
    readonly title: string;
    readonly detail?: string;
    readonly value?: string;
    readonly symbol?: string;
    readonly chevron?: boolean;
    readonly danger?: boolean;
    readonly disabled?: boolean;
    readonly selected?: boolean;
    readonly onPress: M;
  },
) {
  const disabled = options.disabled === true;
  const color = actionColor(disabled, options.danger, theme.ink);
  return h.view.children(
    Pressable(h, {
      props: { disabled, pressedStyle: { opacity: 0.55 } },
      onPress: options.onPress,
    })
      .prop("testID", options.testID ?? `row-${options.id}`)
      .prop("accessible", true)
      .prop("role", "button")
      .prop("accessibilityLabel", options.title)
      .prop("accessibilityState", {
        disabled,
        ...(options.selected === undefined
          ? {}
          : { selected: options.selected }),
      })
      .style(line)
      .children(
        options.symbol !== undefined &&
          h.view
            .style({ width: 30, alignItems: "center" })
            .children(symbol(h, options.symbol, { size: 20, color })),
        h.view
          .style({ flex: 1, gap: 2 })
          .children(
            text(h, options.title, type.body, color),
            options.detail !== undefined &&
              text(h, options.detail, type.footnote, theme.muted),
          ),
        options.value !== undefined &&
          text(h, options.value, type.body, theme.muted),
        options.chevron === true &&
          symbol(h, "chevron.right", { size: 13, color: theme.chevron }),
      ),
  );
}

export function switchCell<M>(
  h: Native.H<M>,
  options: {
    readonly label: string;
    readonly checked: boolean;
    readonly disabled?: boolean;
    readonly onToggle: (checked: boolean) => M;
  },
) {
  return h.view.style(line).children(
    text(h, options.label, { ...type.body, flex: 1 }),
    Switch(h, {
      props: {
        checked: options.checked,
        disabled: options.disabled === true,
        trackColor: { true: theme.ink },
      },
      onToggle: ({ checked }) => options.onToggle(checked),
    })
      .prop("accessibilityLabel", options.label)
      .style({ alignSelf: "center" }),
  );
}

export function menuCell<M>(
  h: Native.H<M>,
  options: {
    readonly id: string;
    readonly title: string;
    readonly value: string;
    readonly menu: ReadonlyArray<MenuSection>;
    readonly disabled?: boolean;
    readonly onSelect: (id: string) => NoInfer<M> | undefined;
  },
) {
  return h.view.style(line).children(
    text(h, options.title, { ...type.body, flex: 1 }),
    nativeButtons(h, {
      id: options.id,
      look: "text",
      items: [
        {
          id: options.id,
          title: options.value,
          label: `${options.title}, ${options.value}`,
          disabled: options.disabled === true,
          menu: options.menu,
        },
      ],
      onSelect: options.onSelect,
    }),
  );
}

export function inputCell<M>(
  h: Native.H<M>,
  options: {
    readonly label: string;
    readonly placeholder: string;
    readonly value: string;
    readonly secure?: boolean;
    readonly url?: boolean;
    readonly multiline?: boolean;
    readonly editable: boolean;
    readonly onInput: (value: string) => NoInfer<M>;
  },
) {
  return h.view.children(
    h.input
      .prop("accessibilityLabel", options.label)
      .prop("placeholder", options.placeholder)
      .prop("placeholderTextColor", theme.muted)
      .prop("value", options.value)
      .prop("secureTextEntry", options.secure === true)
      .prop("multiline", options.multiline === true)
      .prop("keyboardType", options.url === true ? "url" : "default")
      .prop("autoCapitalize", "none")
      .prop("autoCorrect", false)
      .prop("editable", options.editable)
      .style({
        minHeight: options.multiline === true ? 160 : 52,
        color: theme.ink,
        fontSize: options.multiline === true ? 15 : 17,
      })
      .on("input", ({ value }) => options.onInput(value)),
  );
}
