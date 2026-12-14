import { describe, expect, it } from "vitest";
import { stepFrom } from "./annotation-steps";

const marks = [
  { id: "a", top: -900 },
  { id: "b", top: -40 },
  { id: "c", top: 300 },
  { id: "d", top: 2_000 },
];

describe("stepping between margin notes", () => {
  it("goes to the note after or before the open one", () => {
    expect(stepFrom(marks, "b", 1)).toBe(2);
    expect(stepFrom(marks, "b", -1)).toBe(0);
  });

  it("stops at the first and the last note", () => {
    expect(stepFrom(marks, "a", -1)).toBeNull();
    expect(stepFrom(marks, "d", 1)).toBeNull();
  });

  it("starts from where the reader is when no note is open", () => {
    expect(stepFrom(marks, null, 1)).toBe(2);
    expect(stepFrom(marks, null, -1)).toBe(1);
    expect(stepFrom(marks, "gone", 1)).toBe(2);
  });

  it("finds nothing when no note lies that way", () => {
    expect(stepFrom([], null, 1)).toBeNull();
    expect(stepFrom([{ id: "a", top: 10 }], null, -1)).toBeNull();
    expect(stepFrom([{ id: "a", top: -10 }], null, 1)).toBeNull();
  });
});
