import { describe, expect, it } from "vitest";
import { notePassages } from "./note-passages";

const note = {
  _id: "n1",
  selectedText: "Management is",
  contentPlain: "not sure",
  paragraphIndex: 2,
  occurrence: 1,
};

describe("note passages", () => {
  it("marks the passage a note quotes", () => {
    expect(notePassages([note])).toEqual([
      {
        _id: "n1",
        selection: "Management is",
        paragraphIndex: 2,
        occurrence: 1,
        marked: true,
      },
    ]);
  });

  it("skips replies, empty notes and notes on the whole article", () => {
    expect(
      notePassages([
        { ...note, annotationId: "a1" },
        { ...note, contentPlain: " \n" },
        { ...note, selectedText: "" },
      ]),
    ).toEqual([]);
  });
});
