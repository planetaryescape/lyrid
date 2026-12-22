import { describe, expect, it } from "vitest";
import { confirmControl, destructiveControl } from "./settings-controls";

const colours = (classes: string) =>
  new Set(classes.split(" ").filter((name) => name.startsWith("text-[var(")));

describe("settings controls", () => {
  it("shows the confirming button in the danger colour only", () => {
    expect(colours(confirmControl)).toEqual(new Set(["text-[var(--danger)]"]));
  });

  it("keeps the button before the confirmation quiet", () => {
    expect(colours(destructiveControl)).toEqual(
      new Set(["text-[var(--reader-fg-soft)]"]),
    );
  });
});
