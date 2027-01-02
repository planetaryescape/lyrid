import { Schema } from "effect";
import { isFunction } from "../isFunction";
import { nativeModule } from "./nativeModule";

export const Insets = Schema.Struct({
  top: Schema.Finite,
  left: Schema.Finite,
  bottom: Schema.Finite,
  right: Schema.Finite,
});
export interface Insets extends Schema.Schema.Type<typeof Insets> {}

const zero: Insets = { top: 0, left: 0, bottom: 0, right: 0 };
let current: Insets = zero;

const Bridge = Schema.is(Schema.Struct({ insets: Schema.Unknown }));

export function refreshInsets(): Insets {
  const found = nativeModule("LyridInsets");
  if (!Bridge(found) || !isFunction(found.insets)) return current;
  const next: unknown = found.insets();
  if (Schema.is(Insets)(next)) current = next;
  return current;
}

export const insets = (): Insets => current;

refreshInsets();
