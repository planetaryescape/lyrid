import { Native } from "@effect/ui-native";

export const ReadingSlider = Native.hostedView<
  {
    readonly value: number;
    readonly minimum: number;
    readonly maximum: number;
    readonly label: string;
    readonly valueText: string;
    readonly tint: { readonly light: string; readonly dark: string };
  },
  { readonly change: { readonly value: number } }
>("LyridSlider");
