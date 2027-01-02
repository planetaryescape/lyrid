import { Native } from "@effect/ui-native";
import { colorPair } from "./theme";

export interface MenuItem {
  readonly id: string;
  readonly title: string;
  readonly symbol?: string;
  readonly checked?: boolean;
  readonly destructive?: boolean;
  readonly disabled?: boolean;
}
export interface MenuSection {
  readonly title?: string;
  readonly items: ReadonlyArray<MenuItem>;
}
export interface BarItem {
  readonly id: string;
  readonly symbol?: string;
  readonly title?: string;
  readonly label: string;
  readonly disabled?: boolean;
  readonly menu?: ReadonlyArray<MenuSection>;
}
export interface TabItem {
  readonly id: string;
  readonly title: string;
  readonly symbol: string;
}

type Pair = { readonly light: string; readonly dark: string };
type Pressed = { readonly id: string };

const Buttons = Native.hostedView<
  {
    readonly items: ReadonlyArray<BarItem>;
    readonly look: "glass" | "text";
    readonly prefix?: string;
    readonly ink: Pair;
    readonly soft: Pair;
    readonly muted: Pair;
  },
  { readonly activate: Pressed; readonly select: Pressed }
>("LyridButtons");

const Tabs = Native.hostedView<
  {
    readonly items: ReadonlyArray<TabItem>;
    readonly selected: string;
    readonly ink: Pair;
  },
  { readonly select: Pressed }
>("LyridTabBar");

/**
 * Native glass buttons, or a text menu with `look: "text"`. A button with a
 * `menu` opens it; `onSelect` gets the chosen item id.
 */
export function nativeButtons<Msg>(
  h: Native.H<Msg>,
  options: {
    readonly id: string;
    readonly items: ReadonlyArray<BarItem>;
    readonly look?: "glass" | "text";
    readonly prefix?: string;
    readonly onPress?: (id: string) => NoInfer<Msg> | undefined;
    readonly onSelect?: (id: string) => NoInfer<Msg> | undefined;
  },
) {
  return Buttons(h)
    .key(options.id)
    .prop("testID", options.id)
    .props({
      items: options.items,
      look: options.look ?? "glass",
      ...(options.prefix === undefined ? {} : { prefix: options.prefix }),
      ink: colorPair("ink"),
      soft: colorPair("soft"),
      muted: colorPair("muted"),
    })
    .on("activate", ({ id }) => options.onPress?.(id))
    .on("select", ({ id }) => options.onSelect?.(id));
}

export function nativeTabBar<Msg>(
  h: Native.H<Msg>,
  options: {
    readonly items: ReadonlyArray<TabItem>;
    readonly selected: string;
    readonly onSelect: (id: string) => NoInfer<Msg> | undefined;
  },
) {
  return Tabs(h)
    .props({
      items: options.items,
      selected: options.selected,
      ink: colorPair("ink"),
    })
    .on("select", ({ id }) => options.onSelect(id));
}
