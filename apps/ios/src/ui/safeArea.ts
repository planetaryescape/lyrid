import { Native } from "@effect/ui-native";
import { insets } from "./insets";

const element = Native.defineView(
  () =>
    new Native.ViewElement<never, never, Native.ViewEvents, "safeArea">(
      "safeArea",
    ),
  { viewName: "RCTView" },
);

export function SafeArea<Msg>(
  _h: Native.H<Msg>,
): Native.ViewElement<Msg, never, Native.ViewEvents, "safeArea"> {
  const { top, bottom, left, right } = insets();
  return element.style({
    paddingTop: top,
    paddingBottom: bottom,
    paddingLeft: left,
    paddingRight: right,
  });
}

export function SheetSafeArea<Msg>(
  _h: Native.H<Msg>,
): Native.ViewElement<Msg, never, Native.ViewEvents, "safeArea"> {
  const { bottom, left, right } = insets();
  return element.style({
    paddingBottom: bottom,
    paddingLeft: left,
    paddingRight: right,
  });
}
