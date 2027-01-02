export const isFunction = (
  value: unknown,
): value is (input?: unknown) => unknown => typeof value === "function";
