export const firstText = (
  ...values: ReadonlyArray<string | null | undefined>
): string => values.find(Boolean) ?? "";
