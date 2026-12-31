// @vitest-environment happy-dom
import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NoteUnfold, type UnfoldAnnotation } from "./note-unfold";

let root: Root;
const note: UnfoldAnnotation = {
  _id: "a1",
  type: "question",
  anchorText: "annotated phrase",
  content:
    "Which **interruptions** do you invite? See [source](https://example.org). ¶14",
  notePath: "Reading/attention.md",
};

function Phone({
  annotation = note,
  version = 1,
  sheetOpen = false,
  kept = false,
  onKeep = () => {},
  place,
  onStep,
  onFold = () => {},
  onOpenCard = () => {},
}: {
  annotation?: UnfoldAnnotation | null;
  version?: number;
  sheetOpen?: boolean;
  kept?: boolean;
  onKeep?: () => void;
  place?: { index: number; total: number };
  onStep?: (delta: 1 | -1) => void;
  onFold?: () => void;
  onOpenCard?: () => void;
}) {
  const ref = useRef<HTMLElement>(null);
  return (
    <>
      <article ref={ref} data-margin="phone">
        <div data-article-body>
          <p data-para="1">Before.</p>
          <p data-para="2">
            An{" "}
            <mark className="annotation-mark" data-annotation-id="a1">
              annotated phrase
            </mark>{" "}
            here.
          </p>
          <p data-para="3">After.</p>
        </div>
      </article>
      <NoteUnfold
        containerRef={ref}
        version={version}
        annotation={annotation}
        paragraph={2}
        sheetOpen={sheetOpen}
        kept={kept}
        keeping={false}
        onKeep={onKeep}
        source={{ title: "An essay", url: "https://example.com/essay" }}
        place={place}
        onStep={onStep}
        onFold={onFold}
        onOpenCard={onOpenCard}
      />
    </>
  );
}

const body = () => document.querySelector("[data-article-body]") as HTMLElement;
const render = (ui: React.ReactElement) => act(async () => root.render(ui));
const host = () => document.querySelector<HTMLElement>(".note-unfold-host");

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  if (!("escape" in CSS))
    (CSS as unknown as { escape: (s: string) => string }).escape = (s) => s;
  document.body.innerHTML = '<div id="root"></div>';
  root = createRoot(document.getElementById("root") as HTMLElement);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

describe("NoteUnfold", () => {
  it("inserts the note as a sibling directly after its paragraph", async () => {
    await render(<Phone />);
    const unfold = host();
    expect(unfold?.previousElementSibling?.getAttribute("data-para")).toBe("2");
    expect(unfold?.nextElementSibling?.getAttribute("data-para")).toBe("3");
    expect(unfold?.textContent).toContain("question · for you · ¶2");
    expect(unfold?.textContent).toContain(
      "Which interruptions do you invite? See source. ¶14",
    );
  });

  it("adds no element the paragraph numbering would pick up", async () => {
    await render(<Phone />);
    expect(
      host()?.querySelector("p, li, blockquote, h1, h2, h3, pre, figcaption"),
    ).toBeNull();
  });

  it("folds away when the note is closed, and one note leaves no stale host", async () => {
    await render(<Phone />);
    await render(<Phone annotation={null} />);
    expect(host()).toBeNull();
    await render(<Phone />);
    expect(document.querySelectorAll(".note-unfold-host")).toHaveLength(1);
  });

  it("moves to the next note's paragraph", async () => {
    await render(<Phone />);
    body().insertAdjacentHTML(
      "beforeend",
      '<p data-para="4">Later <mark class="annotation-mark" data-annotation-id="a2">phrase</mark>.</p>',
    );
    await render(
      <Phone
        annotation={{ ...note, _id: "a2", content: "Second" }}
        version={2}
      />,
    );
    expect(document.querySelectorAll(".note-unfold-host")).toHaveLength(1);
    expect(host()?.previousElementSibling?.getAttribute("data-para")).toBe("4");
    expect(host()?.textContent).toContain("Second");
  });

  it("rebuilds the host when the article HTML is replaced", async () => {
    await render(<Phone />);
    const html = body().innerHTML.replace(
      /<div class="note-unfold-host"[\s\S]*?<\/div><\/div>/,
      "",
    );
    body().innerHTML = html;
    expect(host()).toBeNull();
    await render(<Phone version={2} />);
    expect(host()?.previousElementSibling?.getAttribute("data-para")).toBe("2");
    expect(host()?.textContent).toContain("Which interruptions");
  });

  it("removes its host on unmount", async () => {
    await render(<Phone />);
    await act(async () => root.unmount());
    expect(host()).toBeNull();
    root = createRoot(document.getElementById("root") as HTMLElement);
  });

  it("folds on Escape, but leaves that to the sheet while it is open", async () => {
    const onFold = vi.fn();
    await render(<Phone onFold={onFold} />);
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(onFold).toHaveBeenCalledTimes(1);
    await render(<Phone onFold={onFold} sheetOpen />);
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(onFold).toHaveBeenCalledTimes(1);
  });

  it("opens the sheet from the sources and follow-up row", async () => {
    const onOpenCard = vi.fn();
    await render(<Phone onOpenCard={onOpenCard} />);
    const buttons = [...(host()?.querySelectorAll("button") ?? [])];
    expect(buttons.map((b) => b.textContent)).toEqual([
      "Sources",
      "Add a reply",
      "Keep",
      "Copy",
    ]);
    await act(async () => buttons[0].click());
    await act(async () => buttons[1].click());
    expect(onOpenCard).toHaveBeenCalledTimes(2);
  });

  it("keeps the note from the unfolded row, and says when it is kept", async () => {
    const onKeep = vi.fn();
    const keep = () =>
      [...(host()?.querySelectorAll("button") ?? [])].find((b) =>
        b.textContent?.startsWith("Ke"),
      );
    await render(<Phone onKeep={onKeep} />);
    expect(keep()?.textContent).toBe("Keep");
    await act(async () => keep()?.click());
    expect(onKeep).toHaveBeenCalledTimes(1);
    await render(<Phone kept onKeep={onKeep} />);
    expect(keep()?.textContent).toBe("Kept");
    expect(keep()?.disabled).toBe(true);
  });

  const pressable = (name: string) =>
    [...(host()?.querySelectorAll("button") ?? [])].find(
      (b) => b.textContent === name,
    );

  it("copies the passage, the note and a link to the article, and says so", async () => {
    const writeText = vi
      .fn<(text: string) => Promise<void>>()
      .mockResolvedValueOnce()
      .mockRejectedValue(new Error("denied"));
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    await render(<Phone />);
    await act(async () => pressable("Copy")?.click());
    expect(writeText.mock.calls[0][0]).toBe(
      `> annotated phrase\n\n${note.content}\n\n— [An essay](https://example.com/essay)`,
    );
    expect(pressable("Copied")).toBeDefined();
    await act(async () => pressable("Copied")?.click());
    expect(pressable("Couldn't copy")).toBeDefined();
  });

  it("steps to the note before and after, and stops at the ends", async () => {
    const onStep = vi.fn();
    await render(<Phone place={{ index: 1, total: 3 }} onStep={onStep} />);
    expect(host()?.textContent).toContain("2 of 3");
    await act(async () => pressable("Next note")?.click());
    await act(async () => pressable("Previous note")?.click());
    expect(onStep.mock.calls).toEqual([[1], [-1]]);
    await render(<Phone place={{ index: 0, total: 2 }} onStep={onStep} />);
    expect(pressable("Previous note")?.disabled).toBe(true);
    expect(pressable("Next note")?.disabled).toBe(false);
    await render(<Phone place={{ index: 0, total: 1 }} onStep={onStep} />);
    expect(pressable("Next note")).toBeUndefined();
  });

  it("only offers Sources when the note has some", async () => {
    await render(<Phone annotation={{ ...note, notePath: undefined }} />);
    expect(
      [...(host()?.querySelectorAll("button") ?? [])].map((b) => b.textContent),
    ).toEqual(["Add a reply", "Keep", "Copy"]);
  });
});

describe("NoteUnfold kinds", () => {
  const kinds = [
    ["tension", "pushback"],
    ["fallacy", "pushback"],
    ["assumption", "pushback"],
    ["unsupported", "pushback"],
    ["other_explanation", "pushback"],
    ["strong_point", "support"],
    ["crux", "support"],
    ["cross_reference", "connection"],
    ["context", "connection"],
    ["question", "connection"],
  ] as const;

  it.each(kinds)(
    "unfolds %s in its family and colour",
    async (type, family) => {
      await render(
        <Phone annotation={{ ...note, type, content: "A short note." }} />,
      );
      const label = host()?.querySelector<HTMLElement>(".sidenote-kind");
      expect(label?.getAttribute("data-family")).toBe(family);
      expect(label?.querySelector(".sidenote-dot")).not.toBeNull();
      expect(
        host()
          ?.querySelector<HTMLElement>(".note-unfold")
          ?.style.getPropertyValue("--kind-color"),
      ).toMatch(/^var\(--kind-/);
    },
  );

  it("names the fallacy and where a connection points", async () => {
    await render(
      <Phone
        annotation={{
          _id: "a1",
          anchorText: "annotated phrase",
          type: "fallacy",
          fallacyName: "false dilemma",
          content: "Leaves out hybrid.",
        }}
      />,
    );
    expect(host()?.textContent).toContain("fallacy · false dilemma · pushback");
    await render(
      <Phone
        annotation={{
          _id: "a1",
          anchorText: "annotated phrase",
          type: "cross_reference",
          articleRefId: "art1",
          content: "Argues the opposite.",
        }}
      />,
    );
    expect(host()?.textContent).toContain("connection · in your library");
    // A connection to an article opens its card for Save for later
    expect(host()?.textContent).toContain("Sources");
  });

  it("draws a kind it doesn't know as a plain pencil note, without failing", async () => {
    await render(
      <Phone
        annotation={{
          _id: "a1",
          anchorText: "annotated phrase",
          type: "something_new" as never,
          content: "From a newer backend.",
        }}
      />,
    );
    const label = host()?.querySelector(".sidenote-kind");
    expect(label?.textContent).toContain("note · ¶2");
    expect(label?.querySelector(".sidenote-dot")).toBeNull();
    expect(label?.hasAttribute("data-family")).toBe(false);
    expect(host()?.textContent).toContain("From a newer backend.");
  });
});
