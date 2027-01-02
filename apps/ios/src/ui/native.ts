import { Native } from "@effect/ui-native";
import { Schema } from "effect";
import { isFunction } from "../isFunction";
import { nativeModule } from "./nativeModule";
import { colorPair } from "./theme";

export interface MenuItem {
  readonly id: string;
  readonly title: string;
  readonly symbol?: string;
  readonly checked?: boolean;
  readonly destructive?: boolean;
  readonly disabled?: boolean;
  /** A submenu; the item then opens it instead of sending `select`. */
  readonly menu?: ReadonlyArray<MenuSection>;
}
export interface MenuSection {
  readonly title?: string;
  /** `medium` is an icon row with labels, `small` icons only. */
  readonly size?: "small" | "medium";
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
    readonly look: "glass" | "plain" | "text";
    readonly prefix?: string;
    readonly ink: Pair;
    readonly soft: Pair;
    readonly muted: Pair;
  },
  { readonly activate: Pressed; readonly select: Pressed }
>("LyridButtons");

const Sheet = Native.hostedView<{ readonly size: "half" | "full" }>(
  "LyridSheet",
);

/** Sets the detents of the page sheet `Modal` it is rendered in. */
export function sheetSize<Msg>(h: Native.H<Msg>, size: "half" | "full") {
  return Sheet(h)
    .key("sheet-size")
    .props({ size })
    .style({ position: "absolute", width: 0, height: 0 });
}

const MeasureBridge = Schema.is(Schema.Struct({ buttonSize: Schema.Unknown }));
const Measured = Schema.is(
  Schema.Struct({ width: Schema.Finite, height: Schema.Finite }),
);

function measuredButton(request: Record<string, unknown>) {
  const found = nativeModule("LyridMeasure");
  if (!MeasureBridge(found) || !isFunction(found.buttonSize)) return undefined;
  const sized: unknown = found.buttonSize(request);
  return Measured(sized) ? sized : undefined;
}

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
    readonly look?: "glass" | "plain" | "text";
    readonly prefix?: string;
    readonly onPress?: (id: string) => NoInfer<Msg> | undefined;
    readonly onSelect?: (id: string) => NoInfer<Msg> | undefined;
  },
) {
  const properties = {
    items: options.items,
    look: options.look ?? "glass",
    ...(options.prefix === undefined ? {} : { prefix: options.prefix }),
    ink: colorPair("ink"),
    soft: colorPair("soft"),
    muted: colorPair("muted"),
  };
  const size = measuredButton(properties);
  return Buttons(h)
    .key(options.id)
    .prop("testID", options.id)
    .props(properties)
    .style(size === undefined ? {} : { width: size.width, height: size.height })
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
