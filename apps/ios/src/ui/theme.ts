import { Native } from "@effect/ui-native";
import { Appearance, PlatformColor } from "@effect/ui-native/kit";
import { Effect, Schema, Stream, SubscriptionRef } from "effect";
import { Command, Subscription } from "effect/ui";
import { isFunction } from "../isFunction";
import { nativeModule } from "./nativeModule";

export const ThemeName = Schema.Literals([
  "auto",
  "paper",
  "sepia",
  "snow",
  "dusk",
  "night",
  "ink",
]);
export type ThemeName = typeof ThemeName.Type;

const base = {
  paper: [
    "#faf8f5",
    "#ffffff",
    "#201d1b",
    "#3b3733",
    "#70675f",
    "#5e5751",
    "#201d1b",
  ],
  sepia: [
    "#f3ead8",
    "#faf4e8",
    "#4a3b2a",
    "#5a4a38",
    "#75634e",
    "#67563f",
    "#4a3b2a",
  ],
  snow: [
    "#ffffff",
    "#f6f6f6",
    "#1a1a1a",
    "#383838",
    "#6b6b6b",
    "#595959",
    "#1a1a1a",
  ],
  dusk: [
    "#34302c",
    "#403b36",
    "#f1ece6",
    "#ded7cf",
    "#b8aea4",
    "#cbc2b8",
    "#9a8d80",
  ],
  night: [
    "#201d1b",
    "#2a2623",
    "#f3f1ef",
    "#dcd7d2",
    "#a3968c",
    "#bdb3aa",
    "#8a7d72",
  ],
  ink: [
    "#0e1014",
    "#191c22",
    "#dde1e8",
    "#c5cad4",
    "#8f96a3",
    "#a9b0bc",
    "#78808e",
  ],
} as const;

const alpha = (hex: string, opacity: number) =>
  `rgba(${[1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16)).join(", ")}, ${opacity})`;

function palette(name: keyof typeof base) {
  const [page, surface, ink, soft, muted, pencil, track] = base[name];
  const dark = name === "dusk" || name === "night" || name === "ink";
  return {
    page,
    surface,
    ink,
    soft,
    muted,
    pencil,
    track,
    rule: alpha(ink, 0.2),
    separator: alpha(ink, 0.11),
    chevron: alpha(ink, 0.27),
    chip: alpha(ink, 0.06),
    lit: alpha(ink, 0.1),
    loud: dark ? "#e8a596" : "#9c3b2a",
  };
}

export const palettes = {
  paper: palette("paper"),
  sepia: palette("sepia"),
  snow: palette("snow"),
  dusk: palette("dusk"),
  night: palette("night"),
  ink: palette("ink"),
};
export type ColorName = keyof ReturnType<typeof palette>;

const Stored = Schema.is(ThemeName);
const Bridge = Schema.is(
  Schema.Struct({
    current: Schema.Unknown,
    save: Schema.Unknown,
  }),
);

function storedTheme(): ThemeName {
  const found = nativeModule("LyridTheme");
  if (!Bridge(found) || !isFunction(found.current)) return "auto";
  const stored: unknown = found.current();
  return Stored(stored) ? stored : "auto";
}

const initialTheme = storedTheme();
const state = Effect.runSync(SubscriptionRef.make<ThemeName>(initialTheme));
let current: ThemeName = initialTheme;

export const currentTheme = (): ThemeName => current;

/** Both appearances of a color, for native views that take plain strings. */
export function colorPair(name: ColorName) {
  return current === "auto"
    ? { light: palettes.paper[name], dark: palettes.night[name] }
    : { light: palettes[current][name], dark: palettes[current][name] };
}

function color(name: ColorName): Native.Color {
  return current === "auto"
    ? PlatformColor.dynamic(colorPair(name))
    : palettes[current][name];
}

export const theme = {
  get page() {
    return color("page");
  },
  get surface() {
    return color("surface");
  },
  get ink() {
    return color("ink");
  },
  get soft() {
    return color("soft");
  },
  get muted() {
    return color("muted");
  },
  get pencil() {
    return color("pencil");
  },
  get track() {
    return color("track");
  },
  get rule() {
    return color("rule");
  },
  get separator() {
    return color("separator");
  },
  get chevron() {
    return color("chevron");
  },
  get chip() {
    return color("chip");
  },
  get lit() {
    return color("lit");
  },
  get loud() {
    return color("loud");
  },
};

export const actionColor = <A>(
  disabled: boolean | undefined,
  danger: boolean | undefined,
  otherwise: A,
) => {
  if (disabled === true) return theme.muted;
  return danger === true ? theme.loud : otherwise;
};

const bridge = Native.Device.useSync((device) => {
  const found: unknown = device.module("LyridTheme");
  return Bridge(found) ? found : undefined;
});

function colorScheme(name: ThemeName) {
  if (name === "auto") return "auto";
  return name === "dusk" || name === "night" || name === "ink"
    ? "dark"
    : "light";
}

const apply = Effect.fnUntraced(function* (name: ThemeName) {
  current = name;
  yield* Appearance.setColorScheme(colorScheme(name));
  yield* SubscriptionRef.set(state, name);
});

export const loadTheme = Effect.gen(function* () {
  const native = yield* bridge;
  const stored: unknown = isFunction(native?.current)
    ? native.current()
    : undefined;
  if (Stored(stored)) yield* apply(stored);
});

export const setTheme = Effect.fnUntraced(function* (name: ThemeName) {
  const native = yield* bridge;
  if (isFunction(native?.save)) native.save(name);
  yield* apply(name);
});

export const LoadTheme = Command.make("Theme.load", {}, () => loadTheme);
export const SetTheme = Command.make(
  "Theme.set",
  { args: { name: ThemeName } },
  ({ name }) => setTheme(name),
);

export const themeChanges = <Msg>(toMessage: (name: ThemeName) => Msg) =>
  Subscription.make(
    "theme",
    SubscriptionRef.changes(state).pipe(Stream.map(toMessage)),
  );
