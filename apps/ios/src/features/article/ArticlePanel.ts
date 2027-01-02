import type { Native } from "@effect/ui-native";
import { Modal, Pressable } from "@effect/ui-native/kit";
import { symbol, text, title } from "../../ui/pieces";
import { nativeButtons } from "../../ui/native";
import { theme } from "../../ui/theme";
import { type } from "../../ui/type";

export type Child<M> = Native.NoTextInput<M>;

export function panel<M>(
  h: Native.H<M>,
  options: {
    readonly title: string;
    readonly close: string;
    readonly onClose: M;
    readonly children: ReadonlyArray<Child<M>>;
  },
) {
  return Modal(h, {
    presentationStyle: "pageSheet",
    animationType: "slide",
    allowSwipeDismissal: true,
    onRequestClose: options.onClose,
  }).children(
    h.view.style({ flex: 1, backgroundColor: theme.page }).children(
      h.view.style({
        alignSelf: "center",
        marginTop: 6,
        width: 36,
        height: 5,
        borderRadius: 3,
        backgroundColor: theme.rule,
      }),
      h.view
        .style({
          minHeight: 60,
          paddingHorizontal: 16,
          flexDirection: "row",
          alignItems: "center",
        })
        .children(
          h.view.style({ width: 80 }),
          h.view
            .style({ flex: 1, alignItems: "center" })
            .children(title(h, options.title, type.headline)),
          h.view.style({ width: 80, alignItems: "flex-end" }).children(
            nativeButtons(h, {
              id: "sheet-done",
              items: [
                { id: "done", title: options.close, label: options.close },
              ],
              onPress: () => options.onClose,
            }),
          ),
        ),
      ...options.children,
    ),
  );
}

export function card<M>(h: Native.H<M>, rows: ReadonlyArray<Child<M> | false>) {
  const shown = rows.filter((row): row is Child<M> => row !== false);
  return h.view
    .style({
      backgroundColor: theme.surface,
      borderRadius: 26,
      paddingHorizontal: 16,
    })
    .children(
      ...shown.map((row, at) =>
        h.view
          .style({
            borderBottomWidth: at === shown.length - 1 ? 0 : 1,
            borderColor: theme.rule,
            minHeight: 52,
            justifyContent: "center",
            paddingVertical: 6,
          })
          .children(row),
      ),
    );
}

export function cardHeader<M>(h: Native.H<M>, words: string) {
  return title(h, words, { ...type.headline, paddingHorizontal: 16 });
}

export function action<M>(
  h: Native.H<M>,
  options: {
    readonly id: string;
    readonly label: string;
    readonly onPress: M;
    readonly symbol?: string;
    readonly small?: boolean;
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
    .prop("testID", options.id)
    .prop("accessible", true)
    .prop("role", "button")
    .prop("accessibilityLabel", options.label)
    .style({
      minHeight: 44,
      flexDirection: "row",
      alignItems: "center",
      gap: 10,
    })
    .children(
      options.symbol !== undefined && symbol(h, options.symbol),
      text(
        h,
        options.label,
        options.small === true ? type.subheadline : type.body,
        options.disabled === true ? theme.muted : theme.ink,
      ),
    );
}
