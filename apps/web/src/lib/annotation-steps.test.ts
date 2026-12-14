// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { openMark, stepFrom } from "./annotation-steps";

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

describe("opening the note a step lands on", () => {
  it("clicks the mark even when the reader has text selected", () => {
    document.body.innerHTML =
      '<p id="p">Some words and <mark tabindex="0">a marked passage</mark>.</p>';
    const mark = document.querySelector("mark") as HTMLElement;
    mark.scrollIntoView = vi.fn();
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    const range = document.createRange();
    range.selectNodeContents(document.getElementById("p") as HTMLElement);
    window.getSelection()?.addRange(range);
    let selectedAtClick: string | undefined;
    mark.addEventListener("click", () => {
      selectedAtClick = window.getSelection()?.toString();
    });

    openMark(mark);
    expect(selectedAtClick).toBe("");
    expect(mark.scrollIntoView).toHaveBeenCalledWith({
      block: "center",
      behavior: "auto",
    });
    expect(document.activeElement).toBe(mark);
    vi.unstubAllGlobals();
  });
});
