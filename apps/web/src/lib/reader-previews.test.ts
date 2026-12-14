import { describe, expect, it } from "vitest";
import {
  annotationInMargin,
  answerNotesFromPreviews,
  type ThreadPreview,
} from "./reader-previews";

const kept = (over: Partial<ThreadPreview> = {}) =>
  ({
    _id: "t1",
    mode: "explain",
    selection: "anchor",
    preview: "A short note.",
    turnCount: 1,
    keptAt: 5,
    annotation: { id: "a1", type: "fallacy", fallacyName: "straw man" },
    ...over,
  }) as ThreadPreview;

describe("a kept margin note", () => {
  it("stays out of the margin while the note it copies is there", () => {
    expect(annotationInMargin(kept(), [{ _id: "a1" }])).toBe(true);
    expect(annotationInMargin(kept(), undefined)).toBe(true);
  });

  it("takes its place once the margin is rewritten without it", () => {
    expect(annotationInMargin(kept(), [{ _id: "a2" }])).toBe(false);
    expect(answerNotesFromPreviews([], [kept()])).toMatchObject([
      { id: "t1", label: "Fallacy · straw man · kept", text: "A short note." },
    ]);
  });

  it("shows beside the note once it has follow-ups of its own", () => {
    expect(annotationInMargin(kept({ turnCount: 3 }), [{ _id: "a1" }])).toBe(
      false,
    );
  });

  it("never hides an ordinary kept answer", () => {
    expect(annotationInMargin(kept({ annotation: undefined }), undefined)).toBe(
      false,
    );
  });
});
